//! Resolved vector geometry shared by live WASM layers and offline exports.
//! Keep coordinates normalized until the final SVG or boolean operand stream.
mod network;
mod stroke;

use std::fmt::Write;

use anyhow::{Context, Result, ensure};
use ash_canvas::scene::contour;
use serde_json::{Value, json};

type Node = [f64; 7];
type Size = [f64; 2];

#[derive(Clone)]
struct Contour<'a> {
    nodes: Vec<Node>,
    closed: bool,
    fill: Option<&'a str>,
    tips: [Option<&'a str>; 2],
}

fn xy(v: &Value) -> Result<Size> {
    Ok([v["x"].as_f64().context("x")?, v["y"].as_f64().context("y")?])
}

fn node(v: &Value, incoming: &Value, outgoing: &Value) -> Result<Node> {
    let [x, y] = xy(v)?;
    let [a, b] = xy(incoming)?;
    let [c, d] = xy(outgoing)?;
    Ok([x, y, a, b, c, d, v["cornerRadius"].as_f64().unwrap_or(0.)])
}

impl<'a> Contour<'a> {
    fn new(nodes: Vec<Node>, closed: bool) -> Self {
        Self {
            nodes,
            closed,
            fill: None,
            tips: [None; 2],
        }
    }

    fn parse(input: &'a Value, primary: bool) -> Result<Self> {
        let list = input["nodes"].as_array().context("anchors")?;
        let mut item = Self::new(
            list.iter()
                .map(|n| node(n, &n["incoming"], &n["outgoing"]))
                .collect::<Result<_>>()?,
            input["closed"].as_bool().context("closed")?,
        );
        if !primary {
            item.fill = input["fill"].as_str();
        }
        if !item.closed {
            item.tips = [0, list.len() - 1].map(|i| list[i]["endpoint"].as_str());
        }
        Ok(item)
    }

    fn reverse(&mut self) {
        self.nodes.reverse();
        self.tips.reverse();
        for n in &mut self.nodes {
            n.swap(2, 4);
            n.swap(3, 5);
        }
    }

    fn round(&mut self, size: Size, smoothing: f64) {
        if self.nodes.iter().any(|n| n[6] > 0.) {
            self.nodes = contour::rounded(&self.nodes, self.closed, size, smoothing);
        }
    }

    fn segments(&self) -> impl Iterator<Item = [f64; 8]> + '_ {
        self.nodes
            .iter()
            .zip(self.nodes.iter().cycle().skip(1))
            .take(self.nodes.len().saturating_sub(usize::from(!self.closed)))
            .map(|(a, b)| [a[0], a[1], a[4], a[5], b[2], b[3], b[0], b[1]])
    }

    fn append(&self, output: &mut String, [w, h]: Size) -> Result<()> {
        let Some(first) = self.nodes.first() else {
            return Ok(());
        };
        write!(output, "M{} {}", first[0] * w, first[1] * h)?;
        for [_, _, ax, ay, bx, by, x, y] in self.segments() {
            write!(
                output,
                "C{} {} {} {} {} {}",
                ax * w,
                ay * h,
                bx * w,
                by * h,
                x * w,
                y * h
            )?;
        }
        if self.closed {
            output.push('Z');
        }
        Ok(())
    }
}

struct Drawing<'a> {
    size: Size,
    fills: Vec<Contour<'a>>,
    strokes: Vec<(f64, &'a str, Vec<Contour<'a>>)>,
    outlines: Vec<Contour<'a>>,
    grouped: bool,
}

impl<'a> Drawing<'a> {
    fn resolve(input: &'a Value, mut inspect: impl FnMut(&[Contour<'_>])) -> Result<Self> {
        ensure!(
            ash_canvas::store::valid_record("path", input),
            "invalid path"
        );
        let size = [
            input["width"].as_f64().context("width")?,
            input["height"].as_f64().context("height")?,
        ];
        ensure!(size.iter().all(|n| *n > 0.), "invalid viewport");
        let smooth = input["cornerSmoothing"].as_f64().unwrap_or(0.);
        let mut paths = Vec::new();
        let mut fills = Vec::new();
        let mut variable = !input["dashArray"].as_array().is_some_and(|d| !d.is_empty());
        let network = input.get("network");
        if let Some(graph) = network {
            variable &= network::resolve(graph, &mut fills, &mut paths)?;
        } else {
            paths.push(Contour::parse(input, true)?);
            for item in input["subpaths"].as_array().into_iter().flatten() {
                paths.push(Contour::parse(item, false)?);
            }
            fills.extend(paths.iter().filter(|p| p.closed).cloned());
        }
        // The exported viewport includes the authored handles before tip
        // trimming and rounding, plus the generated tips and width profiles.
        inspect(&paths);
        for c in &mut fills {
            c.round(size, smooth);
        }
        let mut drawing = Self {
            size,
            fills,
            strokes: vec![],
            outlines: vec![],
            grouped: network.is_some(),
        };
        let width = input["strokeWidth"].as_f64().context("weight")?;
        if width > 0. {
            drawing.stroke(input, paths, width, smooth, variable)?;
        }
        inspect(&drawing.outlines);
        Ok(drawing)
    }

    fn data(&self, contours: &[Contour<'_>]) -> Result<String> {
        let mut d = String::new();
        for c in contours {
            c.append(&mut d, self.size)?;
        }
        Ok(d)
    }
}

/// Convert editable paths to the renderer's fill and stroke layers. Old
/// snapshots keep supplying their precomputed SVG paths unchanged.
pub fn paths(input: &Value) -> Result<Value> {
    paths_with_points(input, |_| {})
}

/// Visit normalized control points while resolving a vector once. A still
/// export uses these for the viewport, independent of the editable frame.
pub fn paths_with_points(input: &Value, mut point: impl FnMut([f64; 2])) -> Result<Value> {
    let drawing = Drawing::resolve(input, |paths| {
        for [x, y, ax, ay, bx, by, _] in paths.iter().flat_map(|c| c.nodes.iter().copied()) {
            point([x, y]);
            point([ax, ay]);
            point([bx, by]);
        }
    })?;
    let mut paints: Vec<(Option<&str>, String)> = Vec::new();
    for contour in &drawing.fills {
        if let Some((_, d)) = paints.iter_mut().find(|(fill, _)| *fill == contour.fill) {
            contour.append(d, drawing.size)?;
        } else {
            let mut d = String::new();
            contour.append(&mut d, drawing.size)?;
            paints.push((contour.fill, d));
        }
    }
    let mut result = Vec::new();
    let rule = if input.get("network").is_some() {
        Some("nonzero")
    } else {
        input["fillRule"].as_str()
    };
    for (fill, d) in paints {
        result.push(json!({"d":d,"fill":fill,"fillRule":rule}));
    }
    let color = input.get("stroke").unwrap_or(&input["fill"]);
    let dash = input["dashArray"]
        .as_array()
        .map(|a| a.iter().map(Value::to_string).collect::<Vec<_>>().join(" "));
    for (width, alignment, contours) in &drawing.strokes {
        let cap = if drawing.grouped && dash.as_ref().is_none_or(String::is_empty) {
            Some("butt")
        } else {
            input["strokeCap"].as_str()
        };
        result.push(json!({"d":drawing.data(contours)?,"fill":"none","stroke":color,"strokeWidth":width,
            "cap":cap,"join":input["strokeJoin"],"alignment":alignment,"fillRule":input["fillRule"],"dash":dash}));
    }
    if !drawing.outlines.is_empty() {
        result
            .push(json!({"d":drawing.data(&drawing.outlines)?,"fill":color,"strokeOutline":true}));
    }
    Ok(Value::Array(result))
}

// Older scene producers send an array of precomputed paths. Live hosts can
// pass a single editable vector object instead. Deserialization compiles the
// geometry once, before the renderer installs the layer in its scene.
pub(crate) fn read<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Vec<crate::artwork::Path>, D::Error> {
    use serde::Deserialize;
    use serde::de::{
        Error, MapAccess, SeqAccess, Visitor,
        value::{MapAccessDeserializer, SeqAccessDeserializer},
    };

    struct PathInput;
    impl<'de> Visitor<'de> for PathInput {
        type Value = Vec<crate::artwork::Path>;

        fn expecting(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            fmt.write_str("a path list or editable vector")
        }

        fn visit_seq<A: SeqAccess<'de>>(self, seq: A) -> Result<Self::Value, A::Error> {
            Vec::deserialize(SeqAccessDeserializer::new(seq))
        }

        fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
            let input = Value::deserialize(MapAccessDeserializer::new(map))?;
            let paint = paths(&input).map_err(A::Error::custom)?;
            serde_json::from_value(paint).map_err(A::Error::custom)
        }
    }

    d.deserialize_any(PathInput)
}

// The desktop host feeds this stream to ash-canvas-geometry. Keep that
// dependency out of the default browser module.
#[cfg(not(target_arch = "wasm32"))]
pub fn write_operand(input: &Value, rows: &mut Vec<f64>) -> Result<()> {
    fn append(rows: &mut Vec<f64>, paths: &[Contour<'_>]) {
        rows.push(paths.len() as f64);
        for path in paths {
            rows.extend([f64::from(path.closed), path.nodes.len() as f64]);
            for node in &path.nodes {
                rows.extend(&node[..6]);
            }
        }
    }

    let dash = input["dashArray"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let join = match input["strokeJoin"].as_str() {
        Some("round") => 1.,
        Some("bevel") => 2.,
        _ => 0.,
    };
    let cap = match input["strokeCap"].as_str() {
        Some("round") => 1.,
        Some("square") => 2.,
        _ => 0.,
    };
    rows.extend([
        0.,
        f64::from(input["fillRule"] == "evenodd"),
        join,
        cap,
        dash.len() as f64,
    ]);
    for part in dash {
        rows.push(part.as_f64().context("dash")?);
    }
    if input["kind"] != "path" {
        ensure!(
            input["kind"] == "rectangle" || input["kind"] == "ellipse",
            "invalid boolean operand"
        );
        let nodes = contour::primitive(input["kind"] == "ellipse")
            .map(|[[x, y], [a, b], [c, d]]| [x, y, a, b, c, d, 0.])
            .to_vec();
        append(rows, &[Contour::new(nodes, true)]);
        rows.extend([0., 0.]);
        return Ok(());
    }
    let shape = Drawing::resolve(input, |_| {})?;
    append(rows, &shape.fills);
    rows.push(shape.strokes.len() as f64);
    for (width, alignment, paths) in &shape.strokes {
        let position = match *alignment {
            "inside" => 1.,
            "outside" => -1.,
            _ => 0.,
        };
        rows.extend([*width, position]);
        append(rows, paths);
    }
    rows.push(f64::from(!shape.outlines.is_empty()));
    if !shape.outlines.is_empty() {
        append(rows, &shape.outlines);
    }
    Ok(())
}

/// Decode the signed cubic runs returned by the shared boolean engine.
#[cfg(not(target_arch = "wasm32"))]
pub fn path_data(mut rows: &[f64], size: Size) -> Result<String> {
    let mut d = String::new();
    while let Some((&n, tail)) = rows.split_first() {
        let (data, next) = tail
            .split_at_checked((n.abs() as usize).checked_mul(6).context("count")?)
            .context("truncated path")?;
        let nodes = data
            .as_chunks::<6>()
            .0
            .iter()
            .map(|&[x, y, a, b, c, d]| [x, y, a, b, c, d, 0.])
            .collect();
        Contour::new(nodes, n > 0.).append(&mut d, size)?;
        rows = next;
    }
    Ok(d)
}
