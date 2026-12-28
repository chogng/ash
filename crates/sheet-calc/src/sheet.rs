mod numeric;
mod ranges;

use crate::Area;
use crate::Functions;
use crate::LIMIT;
use crate::Result;
use crate::Value;
use crate::formula::Expr;
use crate::formula::parse;
use crate::functions::Arg;
use crate::functions::Range;
use crate::graph::Graph;
use crate::wire::Batch;
use crate::wire::Column;
use crate::wire::Delta;
use crate::wire::Input;
use std::collections::BTreeSet;
use std::collections::HashMap;
use std::rc::Rc;

#[derive(PartialEq, Eq, Default)]
enum State {
    #[default]
    Ready,
    Dirty,
    Computing,
}

struct Program {
    // Relative references start at the first row of the copied rectangle.
    origin: Option<usize>,
    expr: Result<Expr>,
    numeric: Option<Box<[numeric::Op]>>,
}

#[derive(Default)]
struct Cell {
    formula: Option<Rc<Program>>,
    value: Option<Result<Value>>,
    reads: Vec<Area>,
    state: State,
    array: bool,
    sent: Option<Value>,
    touched: bool,
}

type Coord = (usize, usize);
type Spills = HashMap<Coord, (usize, Value)>;

#[derive(Default)]
pub struct Sheet {
    pub names: HashMap<String, Area>,
    pub merges: Vec<Area>,
    rows: usize,
    cols: usize,
    height: usize,
    width: usize,
    cells: Vec<Cell>,
    graph: Graph,
    scratch_reads: Vec<Area>,
    ranges: Vec<(Area, Rc<Range>)>,
    arrays: BTreeSet<usize>,
    retry: Vec<usize>,
    passes: usize,
    spill: Spills,
    footprints: HashMap<usize, Area>,
    old_spills: HashMap<Coord, Option<Value>>,
    queue: Vec<usize>,
    cursor: usize,
    touched: Vec<usize>,
    budget: usize,
    depth: usize,
    expression_depth: usize,
}

impl Sheet {
    fn touch(&mut self, key: usize) {
        if !self.cells[key].touched {
            self.touched.push(key);
            self.cells[key].touched = true;
        }
    }

    fn resize(&mut self, rows: usize, cols: usize) {
        if cols != self.cols && self.cols != 0 {
            let mut old = std::mem::take(&mut self.cells);
            self.cells.resize_with(rows * cols, Cell::default);
            for (i, cell) in old.drain(..).enumerate() {
                self.cells[i / self.cols * cols + i % self.cols] = cell;
            }
        } else {
            self.cells.resize_with(rows * cols, Cell::default);
        }
        self.rows = rows;
        self.cols = cols;
    }

    fn rebuild(&mut self, reset_graph: bool) {
        for (coord, (_, value)) in self.spill.drain() {
            self.old_spills.insert(coord, Some(value));
        }
        self.footprints.clear();
        self.height = self.rows;
        self.width = self.cols;
        if reset_graph {
            self.graph.reset(self.rows, self.cols);
        }
        for (key, cell) in self.cells.iter_mut().enumerate() {
            if reset_graph {
                cell.reads.clear();
            }
            if cell.formula.is_some() {
                cell.state = State::Dirty;
                self.queue.push(key);
                if cell.array {
                    self.arrays.insert(key);
                }
            }
        }
    }

    /// Apply one complete input transaction. Calls to step may yield between
    /// formulas, but a second transaction cannot observe the intermediate graph.
    pub fn begin(&mut self, packet: &[u8], functions: &dyn Functions) -> Result<()> {
        if !self.queue.is_empty() || !self.touched.is_empty() {
            return Err("Pending calculation".into());
        }
        let mut batch = Batch::new(packet)?;
        if self.cells.is_empty() && !batch.full() {
            return Err("Missing initial worksheet".into());
        }
        let resize = (batch.rows, batch.cols) != (self.rows, self.cols);
        if resize {
            if batch.rows < self.rows || batch.cols < self.cols {
                return Err("Unexpected shrink".into());
            }
            self.resize(batch.rows, batch.cols);
        }
        let rebuild = resize || batch.full();
        // On a same-shape scalar rewrite keep the previous reads until each
        // formula runs. The usual read-set diff patches only changed paths.
        let mut reset_graph = resize || !self.footprints.is_empty() || !self.graph.can_patch();
        if !batch.columns.is_empty() && !self.names.is_empty() {
            return Err("Formula columns cannot offset named ranges".into());
        }
        let mut shared_columns = 0;
        let mut moved_columns = 0;
        let templates = batch
            .columns
            .iter()
            .enumerate()
            .map(|(index, column)| {
                let Column::Formula(text, relative) = column else {
                    return None;
                };
                let expr = parse(text, &self.names, functions);
                let old = &self.cells[batch.top * self.cols + batch.left + index];
                let origin = relative.then_some(batch.top);
                shared_columns += 1;
                if !reset_graph
                    && let (Some(Ok(prior)), Ok(next)) =
                        (old.formula.as_ref().map(|p| &p.expr), &expr)
                    && (old.formula.as_ref().and_then(|p| p.origin) != origin
                        || !prior.same_reference_layout(next))
                {
                    moved_columns += 1;
                }
                let array = expr.as_ref().is_ok_and(Expr::may_spill);
                let numeric = expr.as_ref().ok().and_then(numeric::compile);
                Some((
                    Rc::new(Program {
                        expr,
                        numeric,
                        origin,
                    }),
                    array,
                ))
            })
            .collect::<Vec<_>>();
        // If most templates moved, clearing the graph in bulk costs less
        // than removing the old edges individually during evaluation.
        reset_graph |= moved_columns > shared_columns / 2;
        let mut changed = Vec::new();
        let mut literals_only = true;
        while let Some((key, input)) = batch.next_cell()? {
            let cell = &mut self.cells[key];
            let was_formula = cell.formula.is_some();
            if was_formula && !rebuild {
                self.graph.replace(key, &cell.reads, &[]);
                cell.reads.clear();
            }
            match input {
                Input::Shared(column) => {
                    let (program, array) =
                        templates[column].as_ref().ok_or("Missing formula column")?;
                    cell.formula = Some(program.clone());
                    cell.array = *array;
                    cell.value = None;
                }
                Input::Formula(text) => {
                    let expr = parse(text, &self.names, functions);
                    cell.array = expr.as_ref().is_ok_and(Expr::may_spill);
                    cell.formula = Some(Rc::new(Program {
                        expr,
                        origin: None,
                        numeric: None,
                    }));
                    cell.value = None;
                }
                Input::Literal(value) => {
                    cell.formula = None;
                    cell.array = false;
                    cell.value = Some(Ok(value));
                }
            }
            let is_formula = cell.formula.is_some();
            literals_only &= !was_formula && !is_formula;
            reset_graph |= was_formula != is_formula || cell.array;
            if !is_formula && cell.sent.is_some() {
                self.touch(key);
            }
            if !rebuild {
                changed.push(key);
            }
        }
        if rebuild || changed.len() >= 64 || changed.len() * 8 >= self.cells.len() {
            self.ranges.clear();
        }
        if rebuild {
            self.rebuild(reset_graph);
        } else if literals_only
            && changed.len() * 8 >= self.cells.len()
            && self.footprints.is_empty()
            && self
                .cells
                .iter()
                .filter(|cell| cell.formula.is_none())
                .count()
                == changed.len()
        {
            // Replacing every literal can hit the same range edge thousands of times.
            // Keep the parsed programs and graph, and visit each formula once.
            for (key, cell) in self.cells.iter_mut().enumerate() {
                if cell.formula.is_some() {
                    cell.state = State::Dirty;
                    self.queue.push(key);
                    if cell.array {
                        self.arrays.insert(key);
                    }
                }
            }
        } else {
            self.invalidate(changed);
        }
        Ok(())
    }

    fn coordinate(&self, key: usize) -> Coord {
        (key / self.cols, key % self.cols)
    }

    fn index(&self, row: usize, col: usize) -> Option<usize> {
        (row < self.rows && col < self.cols).then(|| row * self.cols + col)
    }

    fn invalidate(&mut self, mut changed: Vec<usize>) {
        let mut resize = false;
        let mut cursor = 0;
        let mut covered = 0;
        while cursor < changed.len() {
            if cursor >= covered
                && let Some(batch) = self.graph.batch(&changed[cursor..])
            {
                covered = changed.len();
                for (key, cell) in self.cells.iter().enumerate() {
                    if cell.state == State::Ready && cell.reads.iter().any(|a| batch.intersects(a))
                    {
                        changed.push(key);
                    }
                }
            }
            let key = changed[cursor];
            cursor += 1;
            let cell = &mut self.cells[key];
            if cell.state != State::Ready {
                continue;
            }
            if cell.formula.is_some() {
                cell.state = State::Dirty;
                self.queue.push(key);
                if cell.array {
                    self.arrays.insert(key);
                }
            }
            let (row, col) = self.coordinate(key);
            if !self.ranges.is_empty() {
                self.update_ranges(key, row, col);
            }
            if cursor > covered {
                self.graph.readers(row, col, &mut changed);
            }
            if let Some(area) = self.footprints.remove(&key) {
                resize |= area.bottom >= self.rows || area.right >= self.cols;
                for r in area.top..=area.bottom {
                    for c in area.left..=area.right {
                        if (r, c) == (row, col) {
                            continue;
                        }
                        if let Some((_, value)) = self.spill.remove(&(r, c)) {
                            self.old_spills.entry((r, c)).or_insert(Some(value));
                            self.graph.readers(r, c, &mut changed);
                        }
                    }
                }
            }
        }
        if resize {
            self.height = self
                .footprints
                .values()
                .map(|a| a.bottom + 1)
                .max()
                .unwrap_or(0)
                .max(self.rows);
            self.width = self
                .footprints
                .values()
                .map(|a| a.right + 1)
                .max()
                .unwrap_or(0)
                .max(self.cols);
        }
    }

    /// Returns true when all scalar and spill passes have settled.
    pub fn step(&mut self, functions: &dyn Functions, limit: usize) -> bool {
        for _ in 0..limit {
            self.budget = LIMIT * 2;
            if let Some(key) = self.arrays.pop_first() {
                if self.passes >= 128 {
                    self.cells[key].state = State::Ready;
                    self.cells[key].value = Some(Err("#CYCLE!".into()));
                    self.touch(key);
                } else {
                    let _ = self.read(key, functions);
                }
            } else if !self.retry.is_empty() {
                self.passes += 1;
                let keys = std::mem::take(&mut self.retry);
                self.invalidate(keys);
            } else if self.cursor < self.queue.len() {
                let key = self.queue[self.cursor];
                self.cursor += 1;
                if self.cells[key].state == State::Dirty {
                    let _ = self.read(key, functions);
                }
            } else {
                return true;
            }
        }
        false
    }

    pub fn finish(&mut self) -> Result<Vec<u8>> {
        if self.cursor != self.queue.len() || !self.arrays.is_empty() || !self.retry.is_empty() {
            return Err("Unfinished calculation".into());
        }
        self.queue.clear();
        self.cursor = 0;
        self.passes = 0;
        let mut delta = Delta::new(self.height, self.width, self.touched.len());
        for key in self.touched.drain(..) {
            let cell = &mut self.cells[key];
            cell.touched = false;
            let value = if cell.formula.is_none() {
                None
            } else {
                Some(match cell.value.as_ref().ok_or("Missing value")? {
                    Ok(v) => v.clone(),
                    Err(e) => Value::Text(e.clone()),
                })
            };
            if value != cell.sent {
                delta.add(key / self.cols, key % self.cols, false, value.as_ref());
                cell.sent = value;
            }
        }
        for ((r, c), old) in self.old_spills.drain() {
            let value = self.spill.get(&(r, c)).map(|v| &v.1);
            if old.as_ref() != value {
                delta.add(r, c, true, value);
            }
        }
        Ok(delta.finish())
    }

    fn read_at(&mut self, row: usize, col: usize, f: &dyn Functions) -> Result<Value> {
        if let Some((_, v)) = self.spill.get(&(row, col)) {
            return Ok(v.clone());
        }
        match self.index(row, col) {
            Some(key) => self.read(key, f),
            None => Ok(Value::Empty),
        }
    }

    fn read(&mut self, key: usize, f: &dyn Functions) -> Result<Value> {
        if self.depth >= 128 || self.budget == 0 {
            return Err("#NUM!".into());
        }
        self.budget -= 1;
        let cell = &mut self.cells[key];
        match cell.state {
            State::Ready => return cell.value.clone().unwrap_or(Ok(Value::Empty)),
            State::Computing => return Err("#CYCLE!".into()),
            State::Dirty => {}
        }
        let program = cell.formula.clone().ok_or("#ERROR!")?;
        cell.state = State::Computing;
        self.depth += 1;
        let offset = program.origin.map_or(0, |top| key / self.cols - top);
        let mut reads = std::mem::take(&mut self.scratch_reads);
        let result = match &program.expr {
            Err(e) => Err(e.clone()),
            Ok(expr) => {
                let mut frame = Frame {
                    sheet: self,
                    functions: f,
                    owner: key,
                    offset,
                    reads: &mut reads,
                    locals: Vec::new(),
                };
                let value = if let Some(code) = &program.numeric
                    && let Some(number) = frame.numeric(code)
                {
                    Ok(Value::Number(number))
                } else {
                    // A numeric attempt may have read a prefix before a text,
                    // a pending dependency or a host-only argument was found.
                    frame.reads.clear();
                    frame.eval(expr)
                };
                value
                    .and_then(|v| match v {
                        Value::Array(data) => self.publish_array(key, &data, &mut reads),
                        v => Ok(v),
                    })
                    .and_then(|v| match &v {
                        Value::Number(n) if !n.is_finite() => Err("#NUM!".into()),
                        Value::Text(t) if t.encode_utf16().count() > 32767 => Err("#VALUE!".into()),
                        _ => Ok(v),
                    })
            }
        };
        self.depth -= 1;
        let cell = &mut self.cells[key];
        if reads != cell.reads {
            self.graph.replace(key, &cell.reads, &reads);
            std::mem::swap(&mut cell.reads, &mut reads);
        }
        reads.clear();
        self.scratch_reads = reads;
        cell.state = State::Ready;
        cell.value = Some(result.clone());
        self.touch(key);
        result
    }

    fn publish_array(
        &mut self,
        key: usize,
        data: &[Vec<Value>],
        reads: &mut Vec<Area>,
    ) -> Result<Value> {
        let (top, left) = self.coordinate(key);
        let Some(first) = data.first().filter(|r| !r.is_empty()) else {
            return Err("#VALUE!".into());
        };
        if data.len() == 1 && first.len() == 1 {
            return Ok(first[0].clone());
        }
        let area = Area {
            top,
            left,
            bottom: top + data.len() - 1,
            right: left + first.len() - 1,
        };
        let height = self.height.max(area.bottom + 1);
        let width = self.width.max(area.right + 1);
        if height.saturating_mul(width) > LIMIT {
            if self
                .rows
                .max(area.bottom + 1)
                .saturating_mul(self.cols.max(area.right + 1))
                > LIMIT
            {
                return Err("#SPILL!".into());
            }
            for (&owner, other) in &self.footprints {
                if other.bottom >= self.rows.max(area.bottom + 1)
                    || other.right >= self.cols.max(area.right + 1)
                {
                    if owner > key {
                        self.retry.push(owner);
                    }
                    reads.push(Area::point(other.top, other.left));
                }
            }
            return Err("#SPILL!".into());
        }
        if self.merges.iter().any(|m| m.intersects(area)) {
            return Err("#SPILL!".into());
        }
        for r in top..=area.bottom {
            for c in left..=area.right {
                if (r, c) == (top, left) {
                    continue;
                }
                let old = self.spill.get(&(r, c));
                if old.is_some()
                    || self.index(r, c).is_some_and(|i| {
                        let cell = &self.cells[i];
                        cell.formula.is_some()
                            || match &cell.value {
                                None | Some(Ok(Value::Empty)) => false,
                                Some(Ok(Value::Text(s))) => !s.is_empty(),
                                _ => true,
                            }
                    })
                {
                    if let Some(&(owner, _)) = old
                        && owner > key
                    {
                        self.retry.push(owner);
                    }
                    reads.push(Area::point(r, c));
                    return Err("#SPILL!".into());
                }
            }
        }
        self.ranges.retain(|(a, _)| !a.intersects(area));
        self.height = height;
        self.width = width;
        for (dy, line) in data.iter().enumerate() {
            for (dx, value) in line.iter().enumerate() {
                if dy == 0 && dx == 0 {
                    continue;
                }
                let point = (top + dy, left + dx);
                self.old_spills.entry(point).or_insert(None);
                self.spill.insert(point, (key, value.clone()));
                let offset = self.retry.len();
                self.graph.readers(point.0, point.1, &mut self.retry);
                for i in (offset..self.retry.len()).rev() {
                    if self.cells[self.retry[i]].state != State::Ready {
                        self.retry.swap_remove(i);
                    }
                }
            }
        }
        self.footprints.insert(key, area);
        reads.push(area);
        Ok(first[0].clone())
    }
}

struct Frame<'a> {
    sheet: &'a mut Sheet,
    functions: &'a dyn Functions,
    owner: usize,
    offset: usize,
    reads: &'a mut Vec<Area>,
    locals: Vec<Value>,
}

#[derive(Default)]
struct Aggregate {
    count: usize,
    total: f64,
    min: f64,
    max: f64,
}

impl Aggregate {
    fn add(&mut self, v: &Value) {
        match v {
            Value::Number(n) => {
                self.min = if self.count == 0 {
                    *n
                } else {
                    self.min.min(*n)
                };
                self.max = if self.count == 0 {
                    *n
                } else {
                    self.max.max(*n)
                };
                self.total += n;
                self.count += 1;
            }
            Value::Array(rows) => {
                for cell in rows.iter().flatten() {
                    self.add(cell);
                }
            }
            _ => {}
        }
    }
}

impl Frame<'_> {
    fn area(&self, area: Area) -> Area {
        Area {
            top: area.top + self.offset,
            bottom: area.bottom + self.offset,
            ..area
        }
    }

    fn eval(&mut self, e: &Expr) -> Result<Value> {
        if self.sheet.expression_depth >= 384 {
            return Err("#NUM!".into());
        }
        self.sheet.expression_depth += 1;
        let answer = self.evaluate(e);
        self.sheet.expression_depth -= 1;
        answer
    }

    fn evaluate(&mut self, e: &Expr) -> Result<Value> {
        match e {
            Expr::Literal(v) => Ok(v.clone()),
            Expr::Read(area) => {
                let area = self.area(*area);
                self.reads.push(area);
                if area.single() {
                    return self.sheet.read_at(area.top, area.left, self.functions);
                }
                let height = area.bottom - area.top + 1;
                let width = area.right - area.left + 1;
                if height.saturating_mul(width) > LIMIT {
                    return Err("#NUM!".into());
                }
                let mut data = Vec::with_capacity(height);
                for row in area.top..=area.bottom {
                    let mut line = Vec::with_capacity(width);
                    for col in area.left..=area.right {
                        line.push(self.sheet.read_at(row, col, self.functions)?);
                    }
                    data.push(line);
                }
                Ok(Value::Array(Rc::new(data)))
            }
            Expr::Local(i) => self.locals.get(*i).cloned().ok_or_else(|| "#NAME?".into()),
            Expr::Let(args) => {
                let outer = self.locals.len();
                let result = (|| {
                    let (last, bindings) = args.split_last().ok_or("#VALUE!")?;
                    for arg in bindings {
                        let v = self.eval(arg)?;
                        self.locals.push(v);
                    }
                    self.eval(last)
                })();
                self.locals.truncate(outer);
                result
            }
            Expr::Binary(op, pair) => self.eval(&pair.0)?.binary(op, &self.eval(&pair.1)?),
            Expr::Call(name, args) => self.call(name, args),
        }
    }

    fn call(&mut self, name: &str, args: &[Expr]) -> Result<Value> {
        let get = |i: usize| args.get(i).ok_or("#VALUE!");
        match name {
            "ROW" | "COLUMN" | "ISFORMULA" => {
                let (r, c) = match args.first() {
                    None => self.sheet.coordinate(self.owner),
                    Some(Expr::Read(area)) => {
                        let area = self.area(*area);
                        if name == "ISFORMULA" {
                            self.reads.push(area);
                        }
                        (area.top, area.left)
                    }
                    _ => return Err("#VALUE!".into()),
                };
                if name == "ISFORMULA" {
                    return Ok(Value::Bool(
                        self.sheet
                            .index(r, c)
                            .is_some_and(|i| self.sheet.cells[i].formula.is_some()),
                    ));
                }
                Ok(Value::Number(
                    (if name == "ROW" { r } else { c }) as f64 + 1.,
                ))
            }
            "IF" => {
                if self.eval(get(0)?)?.truth()? {
                    self.eval(get(1)?)
                } else if args.len() > 2 {
                    self.eval(&args[2])
                } else {
                    Ok(Value::Bool(false))
                }
            }
            "IFERROR" | "IFNA" | "ISNA" | "ISERROR" | "ISERR" => match self.eval(get(0)?) {
                Ok(v) => Ok(if name.starts_with("IS") {
                    Value::Bool(false)
                } else {
                    v
                }),
                Err(error) => {
                    let na = &*error == "#N/A";
                    if &*error == "#CYCLE!" || name == "IFNA" && !na {
                        return Err(error);
                    }
                    if name.starts_with("IF") {
                        return if args.len() > 1 {
                            self.eval(&args[1])
                        } else {
                            Ok(Value::Text("".into()))
                        };
                    }
                    Ok(Value::Bool(
                        name == "ISERROR" || if name == "ISNA" { na } else { !na },
                    ))
                }
            },
            "SUM" | "COUNT" | "MIN" | "MAX" | "AVERAGE" => {
                let mut acc = Aggregate::default();
                for arg in args {
                    if let Expr::Read(a) = arg {
                        let a = self.area(*a);
                        self.reads.push(a);
                        for r in a.top..=a.bottom.min(self.sheet.height - 1) {
                            for c in a.left..=a.right.min(self.sheet.width - 1) {
                                acc.add(&self.sheet.read_at(r, c, self.functions)?);
                            }
                        }
                    } else {
                        acc.add(&self.eval(arg)?);
                    }
                }
                Ok(Value::Number(match name {
                    "COUNT" => acc.count as f64,
                    "MIN" => acc.min,
                    "MAX" => acc.max,
                    "AVERAGE" if acc.count == 0 => return Err("#DIV/0!".into()),
                    "AVERAGE" => acc.total / acc.count as f64,
                    _ => acc.total,
                }))
            }
            "SIN" | "SQRT" | "ABS" => {
                let arg = self.eval(get(0)?)?;
                if let Value::Number(n) = arg {
                    return Ok(Value::Number(match name {
                        "SQRT" if n < 0. => return Err("#NUM!".into()),
                        "SQRT" => n.sqrt(),
                        "ABS" => n.abs(),
                        _ => n.sin(),
                    }));
                }
                self.functions.call(name, &[arg])
            }
            "SUMIF" | "SUMIFS" | "COUNTIF" | "COUNTIFS" | "AVERAGEIF" | "AVERAGEIFS"
            | "XLOOKUP" | "XMATCH" | "MATCH" | "VLOOKUP" | "INDEX" => {
                let inputs = args
                    .iter()
                    .map(|arg| self.argument(arg))
                    .collect::<Result<Vec<_>>>()?;
                if let Some(result) = crate::functions::ranged(name, &inputs) {
                    return result;
                }
                let values = inputs.into_iter().map(Arg::into_value).collect::<Vec<_>>();
                self.functions.call(name, &values)
            }
            _ => {
                // Short eager calls are common even in non-shared formulas.
                // Preserve evaluation order and pass the same values to a host fallback.
                let functions = self.functions;
                let invoke = |values: &[Value]| {
                    crate::functions::evaluate(name, values)
                        .unwrap_or_else(|| functions.call(name, values))
                };
                match args {
                    [] => invoke(&[]),
                    [a] => invoke(&[self.eval(a)?]),
                    [a, b] => invoke(&[self.eval(a)?, self.eval(b)?]),
                    _ => {
                        let values = args
                            .iter()
                            .map(|arg| self.eval(arg))
                            .collect::<Result<Vec<_>>>()?;
                        invoke(&values)
                    }
                }
            }
        }
    }
}
