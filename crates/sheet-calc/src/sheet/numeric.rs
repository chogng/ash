//! A bounded numeric program for shared columns. Compilation resolves the
//! operators and call names once. Only ready numeric inputs can bypass the
//! regular evaluator, so a rejected attempt never computes a dependency.
use super::Frame;
use super::State;
use crate::Area;
use crate::Value;
use crate::formula::Expr;
use crate::functions::Annuity;
use crate::functions::CashFlow;
use crate::functions::ScalarFn;

const STACK: usize = 16;

pub(super) enum Op {
    Input(Area),
    Number(f64),
    Add,
    Subtract,
    Multiply,
    Divide,
    Abs,
    Sqrt,
    Sin,
    Round(&'static str),
    Scalar(ScalarFn, usize),
    FixedAnnuity(Annuity, CashFlow),
}

pub(super) fn compile(expr: &Expr) -> Option<Box<[Op]>> {
    let mut code = Vec::new();
    emit(expr, &mut code, 0, 0)?;
    Some(code.into_boxed_slice())
}

// Each operand leaves exactly one value on the stack. The right operand
// starts one slot higher, with the left result below it.
fn emit(expr: &Expr, code: &mut Vec<Op>, base: usize, depth: usize) -> Option<()> {
    // Leave deep expression chains to the interpreter and its depth checks.
    if base >= STACK || depth >= 128 {
        return None;
    }
    let op = match expr {
        Expr::Literal(Value::Number(n)) => Op::Number(*n),
        Expr::Read(area) if area.single() => Op::Input(*area),
        Expr::Binary(name, pair) => {
            let op = match *name {
                "+" => Op::Add,
                "-" => Op::Subtract,
                "*" => Op::Multiply,
                "/" => Op::Divide,
                _ => return None,
            };
            emit(&pair.0, code, base, depth + 1)?;
            emit(&pair.1, code, base + 1, depth + 1)?;
            op
        }
        Expr::Call(name, args) => {
            let args = args.as_slice();
            let op = match (name.as_str(), args) {
                ("ABS", [_]) => Op::Abs,
                ("SQRT", [_]) => Op::Sqrt,
                ("SIN", [_]) => Op::Sin,
                ("ROUND", [_] | [_, _]) => Op::Round("ROUND"),
                ("ROUNDUP", [_] | [_, _]) => Op::Round("ROUNDUP"),
                ("ROUNDDOWN", [_] | [_, _]) => Op::Round("ROUNDDOWN"),
                _ => Op::Scalar(ScalarFn::resolve(name, args.len())?, args.len()),
            };
            // Only literal terms can be reused. A cell reference must stay
            // in the program so edits still invalidate every dependent row.
            if let Op::Scalar(ScalarFn::Annuity(kind), _) = op
                && let [
                    Expr::Literal(Value::Number(rate)),
                    Expr::Literal(Value::Number(periods)),
                    amount,
                ] = args
                && rate.is_finite()
                && *rate > -1.
                && periods.is_finite()
            {
                emit(amount, code, base, depth + 1)?;
                code.push(Op::FixedAnnuity(Annuity::new(*rate, *periods, 0.), kind));
                return Some(());
            }
            for (i, arg) in args.iter().enumerate() {
                if let Expr::Literal(Value::Bool(b)) = arg
                    && matches!(op, Op::Scalar(..))
                    && base + i < STACK
                {
                    code.push(Op::Number(f64::from(*b)));
                } else {
                    emit(arg, code, base + i, depth + 1)?;
                }
            }
            if matches!(op, Op::Round(_)) && args.len() == 1 {
                if base + 1 >= STACK {
                    return None;
                }
                code.push(Op::Number(0.));
            }
            op
        }
        _ => return None,
    };
    code.push(op);
    Some(())
}

impl Frame<'_> {
    // Pack two ready columns straight into cash/date pairs instead of
    // allocating a row vector per value in both input matrices.
    pub(super) fn numeric_rate(&mut self, args: &[Expr]) -> Option<crate::Result<Value>> {
        let [Expr::Read(cash), Expr::Read(dates), rest @ ..] = args else {
            return None;
        };
        let guess = match rest {
            [] => 0.1,
            [Expr::Literal(Value::Number(n))] => *n,
            _ => return None,
        };
        let (cash, dates) = (self.area(*cash), self.area(*dates));
        let n = cash.size();
        if self.sheet.depth != 1
            || self.sheet.input.is_some()
            || !self.sheet.spill.is_empty()
            || cash.left != cash.right
            || dates.left != dates.right
            || n != dates.size()
            || n > self.sheet.budget / 2
            || n > crate::LIMIT
        {
            return None;
        }
        let read = |area: Area, offset| {
            let key = self.sheet.index(area.top + offset, area.left)?;
            let cell = &self.sheet.cells[key];
            match (&cell.state, &cell.value) {
                (State::Ready, Some(Ok(Value::Number(n)))) => Some(*n),
                _ => None,
            }
        };
        let mut series = Vec::with_capacity(n);
        for i in 0..n {
            series.push((read(cash, i)?, read(dates, i)?));
        }
        self.sheet.budget -= 2 * n;
        self.reads.extend([cash, dates]);
        // Always register both dependencies, even on a hit. Retain only
        // the latest series and compare its values, not its coordinates.
        if let Some((previous, seed, rate)) = &self.sheet.last_rate
            && guess == *seed
            && previous == &series
        {
            return Some(Ok(Value::Number(*rate)));
        }
        let mut work = series.clone();
        let result = crate::functions::dated(&mut work, None, guess);
        if let Ok(rate) = result {
            self.sheet.last_rate = Some((series, guess, rate));
        }
        Some(result.map(Value::Number))
    }

    pub(super) fn numeric(&mut self, code: &[Op]) -> Option<f64> {
        // Nested evaluation must respect the caller's depth and read budget.
        if self.sheet.depth != 1 || !self.sheet.spill.is_empty() || self.sheet.budget < code.len() {
            return None;
        }
        let mut stack = [0.; STACK];
        let mut len = 0;
        for op in code {
            match *op {
                Op::Input(source) => {
                    let area = self.area(source);
                    let key = self.sheet.index(area.top, area.left)?;
                    let cell = &self.sheet.cells[key];
                    if cell.state != State::Ready {
                        return None;
                    }
                    let Ok(Value::Number(n)) = cell.value.as_ref()? else {
                        return None;
                    };
                    self.reads.push(area);
                    stack[len] = *n;
                    len += 1;
                }
                Op::Number(n) => {
                    stack[len] = n;
                    len += 1;
                }
                Op::Abs => stack[len - 1] = stack[len - 1].abs(),
                Op::Sqrt => {
                    if stack[len - 1] < 0. {
                        return None;
                    }
                    stack[len - 1] = stack[len - 1].sqrt();
                }
                Op::Sin => stack[len - 1] = stack[len - 1].sin(),
                Op::FixedAnnuity(terms, kind) => {
                    let amount = stack[len - 1];
                    if !amount.is_finite() {
                        return None;
                    }
                    stack[len - 1] = terms.value(kind, amount, 0.);
                }
                Op::Scalar(function, count) => {
                    let start = len - count;
                    stack[start] = function.apply(&stack[start..len]).ok()?;
                    len = start + 1;
                }
                _ => {
                    len -= 1;
                    let (x, y) = (stack[len - 1], stack[len]);
                    stack[len - 1] = match *op {
                        Op::Add => x + y,
                        Op::Subtract => x - y,
                        Op::Multiply => x * y,
                        Op::Divide if y != 0. => x / y,
                        Op::Round(name) => crate::functions::round(name, x, y)?,
                        _ => return None,
                    };
                }
            }
        }
        self.sheet.budget -= self.reads.len();
        Some(stack[0])
    }
}

#[cfg(test)]
mod tests {
    use super::compile;
    use crate::Functions;
    use crate::Result;
    use crate::Value;
    use crate::formula::parse;

    struct Catalog;
    impl Functions for Catalog {
        fn validate(&self, _: &str, _: usize) -> Result<()> {
            Ok(())
        }
        fn call(&self, _: &str, _: &[Value]) -> Result<Value> {
            unreachable!()
        }
    }

    #[test]
    fn numeric_programs_require_bounded_eager_scalar_expressions() {
        let supported = |s: &str| {
            let expr = parse(s, &Default::default(), &Catalog).unwrap();
            compile(&expr).is_some()
        };
        for text in [
            "ROUND(A1/3,2)+ABS(A1*5)",
            "SQRT(A1+B1)-SIN(A2)",
            "ROUNDUP(-A1)+ROUNDDOWN(A1, B1)",
            "PMT(0.01,36,A1*2)",
            "PV(A1,36,B1,0,TRUE)",
            "NORM.DIST(A1/10000,0,1,FALSE)",
            "NORM.S.DIST(A1,TRUE)",
        ] {
            assert!(supported(text), "{text}");
        }
        for text in ["IF(A1,B1,0)", "A1:A2*2", "A1&1", "ROUND(A1,2,0)", "SUM(A1)"] {
            assert!(!supported(text), "{text}");
        }
        let deep = format!("{}1{}", "1+(".repeat(16), ")".repeat(16));
        assert!(!supported(&deep));
        assert!(!supported(&format!("{}1", "1+".repeat(128))));
    }
}
