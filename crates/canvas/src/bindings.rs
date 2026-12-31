//! Variable values stay in the host. A positive reference names a literal,
//! zero denotes a missing publication, and a negative reference names an alias.
//! Resolving one mode selection walks each reachable alias chain at most once.
mod project;
pub use project::project;
pub use project::supports;

use crate::Error;
use crate::Error::InvalidDocument;

struct Variable<'a> {
    collection: usize,
    default: usize,
    values: &'a [i32],
}

fn variables(mut input: &[i32]) -> Result<Vec<Variable<'_>>, Error> {
    let mut rows = Vec::new();
    while !input.is_empty() {
        let Some((&[collection, default, count], rest)) = input.split_first_chunk::<3>() else {
            return Err(InvalidDocument);
        };
        if collection < 0 || default < 0 || default >= count || count as usize > rest.len() {
            return Err(InvalidDocument);
        }
        let (values, tail) = rest.split_at(count as usize);
        rows.push(Variable {
            collection: collection as usize,
            default: default as usize,
            values,
        });
        input = tail;
    }
    Ok(rows)
}

fn target(reference: i32, count: usize) -> Result<usize, Error> {
    let index = reference.unsigned_abs() as usize - 1;
    if index >= count {
        return Err(InvalidDocument);
    }
    Ok(index)
}

/// A removed variable invalidates subscribers through aliases in any mode.
pub fn affected(input: &[i32], removed: &[u32]) -> Result<Vec<u32>, Error> {
    let rows = variables(input)?;
    let mut users = vec![Vec::new(); rows.len()];
    for (index, row) in rows.iter().enumerate() {
        for &edge in row.values {
            if edge < 0 {
                users[target(edge, rows.len())?].push(index as u32);
            }
        }
    }
    let mut seen = vec![false; rows.len()];
    let mut stack = removed.to_vec();
    let mut affected = Vec::new();
    while let Some(slot) = stack.pop() {
        let index = slot as usize;
        let visited = seen.get_mut(index).ok_or(InvalidDocument)?;
        if !*visited {
            *visited = true;
            affected.push(slot);
            stack.extend_from_slice(&users[index]);
        }
    }
    Ok(affected)
}

/// Reject cycles across *all* modes at import, including inactive branches.
/// Use an explicit stack so long token chains don't exhaust the caller's stack.
pub fn validate_aliases(input: &[i32]) -> Result<(), Error> {
    let rows = variables(input)?;
    let mut visited = vec![false; rows.len()];
    let mut active = vec![false; rows.len()];
    let mut stack = Vec::new();
    for start in 0..rows.len() {
        if visited[start] {
            continue;
        }
        stack.push((start, 0));
        while let Some((index, step)) = stack.pop() {
            active[index] = true;
            let Some(&edge) = rows[index].values.get(step) else {
                active[index] = false;
                visited[index] = true;
                continue;
            };
            stack.push((index, step + 1));
            if edge < 0 {
                let next = target(edge, rows.len())?;
                if active[next] {
                    return Err(InvalidDocument);
                }
                if !visited[next] {
                    stack.push((next, 0));
                }
            }
        }
    }
    Ok(())
}

/// Resolve a whole scope in one pass. Override references take priority over
/// aliases. A cycle or blocked ancestor poisons only the affected bindings.
pub fn resolve(input: &[i32], selection: &[i32], overrides: &[i32]) -> Result<Vec<i32>, Error> {
    let rows = variables(input)?;
    if overrides.len() != rows.len() {
        return Err(InvalidDocument);
    }
    let mut resolved = overrides.to_vec();
    let mut done: Vec<_> = overrides.iter().map(|&value| value != 0).collect();
    let mut path = Vec::new();
    for start in 0..rows.len() {
        let mut index = start;
        let value = loop {
            if done[index] {
                break resolved[index];
            }
            done[index] = true;
            resolved[index] = -1;
            path.push(index);
            let row = &rows[index];
            let selected = *selection.get(row.collection).ok_or(InvalidDocument)? as usize;
            let value = row
                .values
                .get(selected)
                .copied()
                .unwrap_or(row.values[row.default]);
            if value >= 0 {
                break value;
            }
            index = target(value, rows.len())?;
        };
        for i in path.drain(..) {
            resolved[i] = value;
        }
    }
    Ok(resolved)
}

pub fn normalize(property: &str, value: f64) -> f64 {
    match property {
        "opacity" => value.clamp(0., 1.),
        "fontWeight" => value.clamp(1., 1000.),
        "letterSpacing" => value,
        "width" | "height" | "fontSize" | "lineHeight" | "strokeWidth" | "maxWidth"
        | "maxHeight" => value.max(0.001),
        _ => value.max(0.),
    }
}

#[cfg(test)]
mod tests;
