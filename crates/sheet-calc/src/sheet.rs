mod numeric;
mod ranges;

use crate::Area;
use crate::Functions;
use crate::LIMIT;
use crate::Result;
use crate::Value;
use crate::formula::Expr;
use crate::formula::parse;
use crate::functions::Range;
use crate::functions::Reduction;
use crate::graph::Graph;
use crate::wire::Batch;
use crate::wire::Column;
use crate::wire::Delta;
use crate::wire::Input;
use std::collections::BTreeMap;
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
type Spills = BTreeMap<Coord, (usize, Value)>;
type InputReader = Box<dyn Fn(usize, usize, f64) -> Result<f64>>;

#[derive(Default, PartialEq, Eq)]
enum Output {
    #[default]
    Delta,
    OnDemand,
}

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
    last_rate: Option<(Vec<(f64, f64)>, f64, f64)>,
    footprints: HashMap<usize, Area>,
    old_spills: HashMap<Coord, Option<Value>>,
    output: Output,
    input: Option<InputReader>,
    volatile: BTreeSet<usize>,
    pending: usize,
    queue: Vec<usize>,
    cursor: usize,
    touched: Vec<usize>,
    budget: usize,
    depth: usize,
    expression_depth: usize,
}

impl Sheet {
    fn touch(&mut self, key: usize) {
        if self.output == Output::Delta && !self.cells[key].touched {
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
        for (coord, (_, value)) in std::mem::take(&mut self.spill) {
            if self.output == Output::Delta {
                self.old_spills.insert(coord, Some(value));
            }
        }
        self.queue.clear();
        self.arrays.clear();
        self.retry.clear();
        self.volatile.clear();
        self.cursor = 0;
        self.pending = 0;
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
                self.pending += 1;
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
        if self.output == Output::Delta && (!self.queue.is_empty() || !self.touched.is_empty()) {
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
        self.passes = 0;
        let mut changed = Vec::new();
        let mut literals_only = true;
        if !rebuild && self.output == Output::OnDemand {
            // Visible cells may have been read ahead of the background cursor.
            // Retain the unread work. Bound stale queue entries after repeated edits.
            if self.pending == 0 {
                self.queue.clear();
                self.cursor = 0;
            } else if self.queue.len() > self.cells.len() * 2 {
                self.queue.clear();
                self.cursor = 0;
                self.queue.extend(
                    self.cells
                        .iter()
                        .enumerate()
                        .filter_map(|(i, c)| (c.state == State::Dirty).then_some(i)),
                );
            }
            changed.extend(std::mem::take(&mut self.volatile));
        }
        while let Some((key, input)) = batch.next_cell()? {
            let cell = &mut self.cells[key];
            let was_formula = cell.formula.is_some();
            if was_formula && !rebuild {
                if cell.state == State::Dirty {
                    self.pending -= 1;
                    self.arrays.remove(&key);
                }
                self.graph.replace(key, &cell.reads, &[]);
                cell.reads.clear();
            }
            cell.state = State::Ready;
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
            && self.output == Output::Delta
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
                    self.pending += 1;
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
                self.pending += 1;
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
                            if self.output == Output::Delta {
                                self.old_spills.entry((r, c)).or_insert(Some(value));
                            }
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

    /// Synchronous readers consume individual values and may edit the sheet
    /// between steps. No publication buffer or second copy of results is needed.
    pub fn on_demand(input: Option<InputReader>) -> Self {
        Self {
            output: Output::OnDemand,
            input,
            ..Self::default()
        }
    }

    pub fn pending(&self) -> usize {
        self.pending.max(usize::from(!self.retry.is_empty()))
    }

    pub fn dimensions(&self) -> (usize, usize) {
        (self.height, self.width)
    }

    pub fn spilled_columns(&self, row: usize) -> impl Iterator<Item = usize> + '_ {
        self.spill
            .range((row, 0)..=(row, usize::MAX))
            .map(|(&(.., col), _)| col)
    }

    fn advance_arrays(&mut self, functions: &dyn Functions) -> bool {
        if let Some(key) = self.arrays.pop_first() {
            if self.cells[key].state == State::Dirty {
                if self.passes >= 128 {
                    self.cells[key].state = State::Ready;
                    self.pending -= 1;
                    self.cells[key].value = Some(Err("#CYCLE!".into()));
                    self.touch(key);
                } else {
                    self.budget = LIMIT * 2;
                    let _ = self.read(key, functions);
                }
            }
        } else if !self.retry.is_empty() {
            self.passes += 1;
            let keys = std::mem::take(&mut self.retry);
            self.invalidate(keys);
        } else {
            return false;
        }
        true
    }

    /// Settle spill anchors before a synchronous read, including a blank cell
    /// requested before the owner of its spill. Leave unrelated scalars lazy.
    pub fn prepare_arrays(&mut self, functions: &dyn Functions) {
        while self.advance_arrays(functions) {}
    }

    pub fn value(&mut self, row: usize, column: usize, functions: &dyn Functions) -> Result<Value> {
        self.prepare_arrays(functions);
        self.budget = LIMIT * 2;
        self.read_at(row, column, functions)
    }

    /// Returns true when all scalar and spill passes have settled.
    pub fn step(&mut self, functions: &dyn Functions, limit: usize) -> bool {
        for _ in 0..limit {
            if self.advance_arrays(functions) {
                continue;
            }
            if self.cursor >= self.queue.len() {
                return true;
            }
            let key = self.queue[self.cursor];
            self.cursor += 1;
            if self.cells[key].state == State::Dirty {
                self.budget = LIMIT * 2;
                let _ = self.read(key, functions);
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
            if let Value::Error(e) = v {
                return Err((*e).into());
            }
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
            State::Ready => {
                if let Some(input) = &self.input
                    && cell.formula.is_none()
                    && let Some(Ok(Value::Number(n))) = &cell.value
                {
                    return input(key / self.cols, key % self.cols, *n).map(Value::Number);
                }
                return cell.value.clone().unwrap_or(Ok(Value::Empty));
            }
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
                let value = if frame.sheet.input.is_none()
                    && let Some(code) = &program.numeric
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
        self.pending -= 1;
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
        let projected = |v: &Value| match v {
            Value::Empty => Value::Number(0.),
            _ => v.clone(),
        };
        let (top, left) = self.coordinate(key);
        let Some(first) = data.first().filter(|r| !r.is_empty()) else {
            return Err("#VALUE!".into());
        };
        if data.len() == 1 && first.len() == 1 {
            return Ok(projected(&first[0]));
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
                if self.output == Output::Delta {
                    self.old_spills.entry(point).or_insert(None);
                }
                self.spill.insert(point, (key, projected(value)));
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
        Ok(projected(&first[0]))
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

    fn visit(&mut self, args: &[Expr], reduction: &mut Reduction) -> Result<()> {
        for arg in args {
            if let Expr::Read(a) = arg {
                let a = self.area(*a);
                self.reads.push(a);
                for r in a.top..=a.bottom.min(self.sheet.height - 1) {
                    for c in a.left..=a.right.min(self.sheet.width - 1) {
                        reduction.accept(self.sheet.read_at(r, c, self.functions), false)?;
                    }
                }
            } else {
                reduction.accept(self.eval(arg), true)?;
            }
        }
        Ok(())
    }

    fn call(&mut self, name: &str, args: &[Expr]) -> Result<Value> {
        if matches!(name, "TODAY" | "NOW" | "RAND" | "RANDBETWEEN") {
            self.sheet.volatile.insert(self.owner);
        }
        let get = |i: usize| args.get(i).ok_or("#VALUE!");
        if name == "XIRR"
            && let Some(answer) = self.numeric_rate(args)
        {
            return answer;
        }
        match name {
            "ROW" | "COLUMN" | "ISFORMULA" => {
                let (r, c) = match args.first() {
                    None => self.sheet.coordinate(self.owner),
                    Some(Expr::Read(area)) => {
                        let area = self.area(*area);
                        if name == "ISFORMULA" {
                            self.reads.push(area);
                        }
                        if !area.single() {
                            if area.size() > LIMIT {
                                return Err("#NUM!".into());
                            }
                            let bottom = if name == "COLUMN" {
                                area.top
                            } else {
                                area.bottom
                            };
                            let right = if name == "ROW" { area.left } else { area.right };
                            let data = (area.top..=bottom)
                                .map(|r| {
                                    (area.left..=right)
                                        .map(|c| match name {
                                            "ROW" => Value::Number((r + 1) as f64),
                                            "COLUMN" => Value::Number((c + 1) as f64),
                                            _ => Value::Bool(self.sheet.index(r, c).is_some_and(
                                                |i| self.sheet.cells[i].formula.is_some(),
                                            )),
                                        })
                                        .collect()
                                })
                                .collect();
                            return Ok(Value::Array(Rc::new(data)));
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
            "ISBLANK" | "ISNUMBER" | "ISLOGICAL" | "ISTEXT" | "ISNONTEXT" | "TYPE" => {
                match self.eval(get(0)?) {
                    Err(e) if &*e == "#CYCLE!" => Err(e),
                    Err(_) if name == "TYPE" => Ok(Value::Number(16.)),
                    Err(_) => Ok(Value::Bool(name == "ISNONTEXT")),
                    Ok(Value::Array(rows)) if name != "TYPE" => {
                        let data = rows
                            .iter()
                            .map(|row| {
                                row.iter()
                                    .map(|v| {
                                        crate::functions::eager(
                                            self.functions,
                                            name,
                                            std::slice::from_ref(v),
                                        )
                                    })
                                    .collect::<Result<Vec<_>>>()
                            })
                            .collect::<Result<Vec<_>>>()?;
                        Ok(Value::Array(Rc::new(data)))
                    }
                    Ok(v) => crate::functions::eager(self.functions, name, &[v]),
                }
            }
            "ERROR.TYPE" => {
                let Err(error) = self.eval(get(0)?) else {
                    return Err("#N/A".into());
                };
                if &*error == "#CYCLE!" {
                    return Err(error);
                }
                [
                    "#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A",
                ]
                .iter()
                .position(|&s| s == &*error)
                .map(|i| Value::Number((i + 1) as f64))
                .ok_or_else(|| "#N/A".into())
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
            _ if let Some(mut reduction) = Reduction::new(name) => {
                if reduction.uses_moments()
                    && args
                        .iter()
                        .any(|arg| matches!(arg, Expr::Read(a) if a.size()>LIMIT))
                {
                    return Err("#NUM!".into());
                }
                self.visit(args, &mut reduction)?;
                reduction.result()
            }
            _ if crate::functions::uses_ranges(name) => {
                let invoke = |inputs: &[crate::functions::Arg]| {
                    crate::functions::ranged(name, inputs).unwrap_or_else(|| Err("#VALUE!".into()))
                };
                // Avoid a heap allocation for common two- and three-range calls.
                match args {
                    [a, b] => invoke(&[self.argument(a)?, self.argument(b)?]),
                    [a, b, c] => {
                        // SUMIF and AVERAGEIF use the criteria rectangle's dimensions
                        // starting at the top-left of the supplied result range.
                        let resized;
                        let result = if matches!(name, "SUMIF" | "AVERAGEIF")
                            && let (Expr::Read(criteria), Expr::Read(anchor)) = (a, c)
                        {
                            let mut area = *anchor;
                            area.bottom = area
                                .top
                                .checked_add(criteria.bottom - criteria.top)
                                .ok_or("#REF!")?;
                            area.right = area
                                .left
                                .checked_add(criteria.right - criteria.left)
                                .ok_or("#REF!")?;
                            resized = Expr::Read(area);
                            &resized
                        } else {
                            c
                        };
                        invoke(&[self.argument(a)?, self.argument(b)?, self.argument(result)?])
                    }
                    _ => invoke(
                        &args
                            .iter()
                            .map(|arg| self.argument(arg))
                            .collect::<Result<Vec<_>>>()?,
                    ),
                }
            }
            _ => {
                let functions = self.functions;
                let invoke = |values: &[Value]| crate::functions::eager(functions, name, values);
                match args {
                    [] => invoke(&[]),
                    [a] => invoke(&[self.eval(a)?]),
                    [a, b] => invoke(&[self.eval(a)?, self.eval(b)?]),
                    _ if args.len() <= 6 => {
                        let mut values = [const { Value::Empty }; 6];
                        for (dst, arg) in values.iter_mut().zip(args) {
                            *dst = self.eval(arg)?;
                        }
                        invoke(&values[..args.len()])
                    }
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
