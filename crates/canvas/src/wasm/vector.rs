use wasm_bindgen::prelude::*;

use crate::scene::SceneError;
use crate::scene::contour;
use crate::scene::stroke;
use crate::scene::vector;

fn rows<const N: usize>(input: &[f64]) -> Result<&[[f64; N]], JsError> {
    let (rows, tail) = input.as_chunks::<N>();
    if !tail.is_empty() || !input.iter().all(|v| v.is_finite()) {
        return Err(SceneError::InvalidScene.into());
    }
    Ok(rows)
}

#[wasm_bindgen(js_name = cubicSamples)]
pub fn cubic_samples(controls: &[f64], times: &[f64]) -> Result<Vec<f64>, JsError> {
    let curve: [[f64; 2]; 4] = rows(controls)?
        .try_into()
        .map_err(|_| SceneError::InvalidScene)?;
    Ok(times.iter().flat_map(|&t| vector::at(curve, t)).collect())
}

#[wasm_bindgen]
pub struct CanvasRegions(vector::Regions);

#[wasm_bindgen]
impl CanvasRegions {
    #[wasm_bindgen(constructor)]
    pub fn new(vertices: usize, input: &[f64]) -> Result<Self, JsError> {
        Ok(Self(
            vector::Network::new(vertices, rows(input)?)?.regions(),
        ))
    }
    #[wasm_bindgen(js_name=takeRows)]
    pub fn take_rows(&mut self) -> Vec<f64> {
        std::mem::take(&mut self.0.rows)
    }
    pub fn pick(&self, x: f64, y: f64) -> Option<usize> {
        self.0.pick([x, y])
    }
    pub fn fills(&self, flags: &[u8]) -> Result<Vec<i32>, JsError> {
        Ok(self.0.fills(flags)?)
    }
    pub fn paint(
        &self,
        input: &[f64],
        lengths: &[u32],
        even_odd: bool,
    ) -> Result<Vec<i32>, JsError> {
        Ok(self.0.paint(rows(input)?, lengths, even_odd)?)
    }
}

#[wasm_bindgen(js_name = networkStrokes)]
pub fn network_strokes(vertices: usize, input: &[f64]) -> Result<Vec<i32>, JsError> {
    Ok(vector::Network::new(vertices, rows(input)?)?.strokes())
}

#[wasm_bindgen(js_name = simplifyNetwork)]
pub fn simplify_network(
    points: &[f64],
    input: &[f64],
    w: f64,
    h: f64,
    tolerance: f64,
    heal: Option<Box<[u32]>>,
) -> Result<Option<Vec<f64>>, JsError> {
    if !(w > 0. && h > 0. && w.is_finite() && h.is_finite() && tolerance.is_finite()) {
        return Err(SceneError::InvalidScene.into());
    }
    let points = rows(points)?;
    Ok(vector::Network::new(points.len(), rows(input)?)?
        .simplified(points, [w, h], tolerance, heal.as_deref())?
        .map(encode_network))
}

#[wasm_bindgen(js_name = splitNetwork)]
pub fn split_network(
    points: &[f64],
    input: &[f64],
    index: usize,
    t: f64,
) -> Result<Vec<f64>, JsError> {
    let points = rows(points)?;
    Ok(encode_network(
        vector::Network::new(points.len(), rows(input)?)?.split_edge(points, index, t)?,
    ))
}

#[wasm_bindgen(js_name = connectNetwork)]
pub fn connect_network(
    points: &[f64],
    input: &[f64],
    start: usize,
    end: usize,
) -> Result<Option<Vec<f64>>, JsError> {
    let points = rows(points)?;
    Ok(vector::Network::new(points.len(), rows(input)?)?
        .connect(points, start, end)?
        .map(encode_network))
}

#[wasm_bindgen(js_name = removeNetwork)]
pub fn remove_network(
    points: &[f64],
    input: &[f64],
    vertices: &[u32],
    edge: Option<u32>,
) -> Result<Option<Vec<f64>>, JsError> {
    let points = rows(points)?;
    Ok(vector::Network::new(points.len(), rows(input)?)?
        .remove(points, vertices, edge.map(|v| v as usize))?
        .map(encode_network))
}

#[wasm_bindgen(js_name = oppositeHandle)]
pub fn opposite_handle(
    vertices: usize,
    input: &[f64],
    index: usize,
    outgoing: bool,
    point: &[f64],
    equal: bool,
) -> Result<Option<Vec<f64>>, JsError> {
    let &[x, y, w, h] = point else {
        return Err(SceneError::InvalidScene.into());
    };
    Ok(vector::Network::new(vertices, rows(input)?)?
        .opposite(index, outgoing, [x, y], [w, h], equal)?
        .map(Vec::from))
}

#[wasm_bindgen(js_name = nearestSegment)]
pub fn nearest_segment(
    input: &[f64],
    w: f64,
    h: f64,
    x: f64,
    y: f64,
    tolerance: f64,
) -> Result<Option<Vec<f64>>, JsError> {
    Ok(vector::nearest(rows(input)?, [w, h], [x, y], tolerance).map(|result| result.to_vec()))
}

fn handles(mode: &str) -> Result<contour::Handles, JsError> {
    match mode {
        "corner" => Ok(contour::Handles::Corner),
        "none" => Ok(contour::Handles::Free),
        "angle" => Ok(contour::Handles::Angle),
        "angle-length" => Ok(contour::Handles::Equal),
        _ => Err(SceneError::InvalidScene.into()),
    }
}

#[wasm_bindgen(js_name = pathHandles)]
pub fn path_handles(
    input: &[f64],
    selected: &[u32],
    closed: bool,
    w: f64,
    h: f64,
    mode: &str,
) -> Result<Vec<f64>, JsError> {
    if !(w > 0. && h > 0. && w.is_finite() && h.is_finite()) {
        return Err(SceneError::InvalidScene.into());
    }
    Ok(contour::handles(
        rows(input)?,
        selected,
        closed,
        [w, h],
        handles(mode)?,
    ))
}

#[wasm_bindgen(js_name = networkHandles)]
pub fn network_handles(
    vertices: usize,
    input: &[f64],
    selected: &[u32],
    mode: &str,
) -> Result<Vec<f64>, JsError> {
    Ok(vector::Network::new(vertices, rows(input)?)?.handles(selected, handles(mode)?))
}

#[wasm_bindgen(js_name = cutNetwork)]
pub fn cut_network(points: &[f64], input: &[f64], index: usize) -> Result<Vec<f64>, JsError> {
    let points = rows(points)?;
    Ok(encode_network(
        vector::Network::new(points.len(), rows(input)?)?.cut(points, index)?,
    ))
}

#[wasm_bindgen(js_name = cutContour)]
pub fn cut_contour(count: usize, closed: bool, index: usize) -> Vec<usize> {
    contour::cut(count, closed, index)
}

#[wasm_bindgen(js_name = joinContours)]
pub fn join_contours(input: &[f64], w: f64, h: f64) -> Result<Vec<u8>, JsError> {
    Ok(contour::join(
        rows(input)?
            .try_into()
            .map_err(|_| SceneError::InvalidScene)?,
        [w, h],
    )
    .map(u8::from)
    .to_vec())
}

#[wasm_bindgen(js_name = movePathNode)]
pub fn move_node(input: &[f64], point: usize, mode: &str) -> Result<Vec<f64>, JsError> {
    let [x, y, ix, iy, ox, oy, tx, ty, w, h]: [f64; 10] = input.try_into()?;
    if point > 2 {
        return Err(SceneError::InvalidScene.into());
    }
    Ok(
        contour::move_node([[x, y], [ix, iy], [ox, oy]], point, [tx, ty], [w, h], mode)
            .as_flattened()
            .to_vec(),
    )
}

#[wasm_bindgen(js_name = primitiveContour)]
pub fn primitive(ellipse: bool) -> Vec<f64> {
    contour::primitive(ellipse)
        .as_flattened()
        .as_flattened()
        .to_vec()
}

#[wasm_bindgen(js_name = normalizeContour)]
pub fn normalize(input: &mut [f64]) -> Result<Vec<f64>, JsError> {
    let (points, tail) = input.as_chunks_mut::<2>();
    if !tail.is_empty() {
        return Err(SceneError::InvalidScene.into());
    }
    Ok(contour::normalize(points).to_vec())
}

#[wasm_bindgen(js_name = strokeSamples)]
pub fn stroke_samples(input: &[f64]) -> Result<Vec<f64>, JsError> {
    Ok(stroke::samples(rows(input)?).into_flattened())
}

#[wasm_bindgen(js_name = widthStops)]
pub fn width_stops(input: &[f64], closed: bool) -> Result<Vec<f64>, JsError> {
    Ok(stroke::stops(rows(input)?, closed).into_flattened())
}

#[wasm_bindgen(js_name = widthAt)]
pub fn width_at(input: &[f64], position: f64) -> Result<Vec<f64>, JsError> {
    Ok(stroke::width(rows(input)?, position).to_vec())
}

#[wasm_bindgen(js_name = strokeLocation)]
pub fn stroke_location(input: &[f64], position: f64) -> Result<Option<Vec<f64>>, JsError> {
    Ok(stroke::locate(rows(input)?, position).map(|p| p.to_vec()))
}

#[wasm_bindgen(js_name = nearestStroke)]
pub fn nearest_stroke(
    input: &[f64],
    x: f64,
    y: f64,
    tolerance: f64,
) -> Result<Option<Vec<f64>>, JsError> {
    Ok(stroke::nearest(rows(input)?, [x, y], tolerance).map(|p| p.to_vec()))
}

#[wasm_bindgen(js_name = strokeOutline)]
pub fn stroke_outline(
    source: &[f64],
    stops: &[f64],
    width: f64,
    closed: bool,
    join: &str,
    cap: &str,
) -> Result<Vec<f64>, JsError> {
    let mut result = Vec::new();
    for contour in stroke::outline(rows(source)?, rows(stops)?, width, closed, join, cap) {
        result.push(contour.len() as f64);
        result.extend(contour.into_flattened());
    }
    Ok(result)
}

#[wasm_bindgen(js_name = pointBounds)]
pub fn point_bounds(input: &[f64], minimum: f64) -> Result<Vec<f64>, JsError> {
    Ok(contour::point_bounds(rows(input)?, minimum).to_vec())
}

#[wasm_bindgen(js_name = fitPath)]
pub fn fit_path(frame: &[f64], input: &[f64]) -> Result<Vec<f64>, JsError> {
    let frame: [f64; 5] = frame.try_into()?;
    Ok(contour::fit(frame.into(), rows(input)?).to_vec())
}

#[wasm_bindgen(js_name = roundCorners)]
pub fn round_corners(
    input: &[f64],
    closed: bool,
    w: f64,
    h: f64,
    smoothing: f64,
) -> Result<Vec<f64>, JsError> {
    Ok(contour::rounded(rows(input)?, closed, [w, h], smoothing).into_flattened())
}

#[wasm_bindgen(js_name = alignedStrokeWidth)]
pub fn aligned_width(width: f64, aligned: bool, variable: bool) -> Option<f64> {
    stroke::aligned_width(width, aligned, variable)
}

#[wasm_bindgen(js_name = endpointInset)]
pub fn inset(style: &str, weight: f64) -> f64 {
    stroke::inset(style, weight)
}

#[wasm_bindgen(js_name = trimStroke)]
pub fn trim_stroke(input: &[f64], w: f64, h: f64, inset: f64) -> Result<Option<Vec<f64>>, JsError> {
    Ok(contour::trim(rows(input)?, [w, h], inset).map(|result| result.to_vec()))
}

#[wasm_bindgen(js_name = endpointDirection)]
pub fn endpoint_direction(input: &[f64], w: f64, h: f64) -> Result<Vec<f64>, JsError> {
    Ok(stroke::direction(rows(input)?.try_into()?, [w, h]).to_vec())
}

#[wasm_bindgen(js_name = endpointContour)]
pub fn endpoint_contour(style: &str, input: &[f64]) -> Result<Vec<f64>, JsError> {
    let [x, y, ux, uy, w, h, width]: [f64; 7] = input.try_into()?;
    Ok(stroke::endpoint(style, [x, y], [ux, uy], [w, h], width).into_flattened())
}

#[wasm_bindgen(js_name = widthTargets)]
pub fn width_targets(
    samples: &[f64],
    counts: &[u32],
    contour: usize,
    anchors: &[f64],
    widths: &[f64],
) -> Result<Vec<f64>, JsError> {
    let mut data = rows::<3>(samples)?;
    let mut paths = Vec::with_capacity(counts.len());
    for &count in counts {
        let (path, rest) = data
            .split_at_checked(count as usize)
            .ok_or(SceneError::InvalidScene)?;
        paths.push(path);
        data = rest;
    }
    if !data.is_empty() || contour >= paths.len() {
        return Err(SceneError::InvalidScene.into());
    }
    Ok(stroke::snap_targets(
        &paths,
        contour,
        rows(anchors)?,
        widths,
    ))
}

#[wasm_bindgen(js_name = snapWidth)]
pub fn snap_width(targets: &[f64], position: f64, length: f64, tolerance: f64) -> f64 {
    stroke::snap(targets, position, length, tolerance)
}

/// The vertex map is followed by the output vertex and edge tables, then
/// one length-prefixed list of replacement segments per original edge.
fn encode_network(edit: vector::NetworkEdit) -> Vec<f64> {
    let mut result =
        Vec::with_capacity(edit.mapping.len() + edit.vertices.len() * 3 + edit.edges.len() * 7);
    let source = |index: Option<usize>| index.map_or(-1., |i| i as f64);
    result.extend(
        edit.mapping
            .into_iter()
            .map(|i| if i == usize::MAX { -1. } else { i as f64 }),
    );
    result.push(edit.vertices.len() as f64);
    for (original, [x, y]) in edit.vertices {
        result.extend([source(original), x, y]);
    }
    result.push(edit.edges.len() as f64);
    for (original, [start, end], [[a, b], [c, d]]) in edit.edges {
        result.extend([source(original), start as f64, end as f64, a, b, c, d]);
    }
    for segments in edit.replacements {
        result.push(segments.len() as f64);
        result.extend(segments.into_iter().map(|i| i as f64));
    }
    result
}

#[wasm_bindgen(js_name = mergeNetwork)]
pub fn merge_network(
    points: &[f64],
    input: &[f64],
    selected: &[u32],
    target: Option<u32>,
) -> Result<Option<Vec<f64>>, JsError> {
    let points = rows(points)?;
    let network = vector::Network::new(points.len(), rows(input)?)?;
    Ok(network.merge(points, selected, target)?.map(encode_network))
}

#[wasm_bindgen(js_name = intersectNetwork)]
pub fn intersect_network(points: &[f64], input: &[f64], hits: &[f64]) -> Result<Vec<f64>, JsError> {
    let points = rows(points)?;
    let network = vector::Network::new(points.len(), rows(input)?)?;
    Ok(encode_network(network.intersect(points, rows(hits)?)?))
}

#[wasm_bindgen(js_name = moveNetwork)]
pub fn move_network(
    points: &[f64],
    input: &[f64],
    selected: &[u32],
    dx: f64,
    dy: f64,
) -> Result<Vec<f64>, JsError> {
    let points = rows(points)?;
    Ok(vector::Network::new(points.len(), rows(input)?)?.translated(points, selected, [dx, dy])?)
}

#[wasm_bindgen]
pub struct CanvasAnchors(Vec<[f64; 2]>);

#[wasm_bindgen]
impl CanvasAnchors {
    #[wasm_bindgen(constructor)]
    pub fn new(points: &[f64]) -> Result<Self, JsError> {
        Ok(Self(rows(points)?.to_vec()))
    }

    pub fn nearest(
        &self,
        skip: usize,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        radius: f64,
    ) -> Option<usize> {
        vector::nearest_anchor(&self.0, skip, [x, y], [w, h], radius)
    }
}
