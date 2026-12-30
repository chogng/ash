//! Software encoder fallback for native bi-planar video-range surfaces.
pub(crate) fn to_i420(
    width: usize,
    height: usize,
    y: &[u8],
    y_stride: usize,
    uv: &[u8],
    uv_stride: usize,
) -> Option<Vec<u8>> {
    if width == 0
        || height == 0
        || !width.is_multiple_of(2)
        || !height.is_multiple_of(2)
        || y_stride < width
        || uv_stride < width
    {
        return None;
    }
    let y = y.get(..y_stride.checked_mul(height)?)?;
    let uv = uv.get(..uv_stride.checked_mul(height / 2)?)?;
    let pixels = width.checked_mul(height)?;
    let mut planes = vec![0u8; pixels.checked_add(pixels / 2)?];
    let (luma, chroma) = planes.split_at_mut(pixels);
    for (src, dst) in y.chunks_exact(y_stride).zip(luma.chunks_exact_mut(width)) {
        dst.copy_from_slice(&src[..width]);
    }
    let (u, v) = chroma.split_at_mut(pixels / 4);
    let pairs = uv
        .chunks_exact(uv_stride)
        .flat_map(|row| row[..width].as_chunks::<2>().0.iter());
    for (pair, (cb, cr)) in pairs.zip(u.iter_mut().zip(v)) {
        *cb = pair[0];
        *cr = pair[1];
    }
    Some(planes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_independent_plane_padding_and_keeps_chroma_order() {
        let y = [1, 2, 0, 3, 4, 0, 5, 6, 0, 7, 8, 0];
        let uv = [9, 11, 0, 0, 10, 12, 0, 0];
        assert_eq!(
            to_i420(2, 4, &y, 3, &uv, 4).unwrap(),
            (1..=12).collect::<Vec<u8>>()
        );
        assert!(to_i420(2, 4, &y, 3, &uv[..7], 4).is_none());
        assert!(to_i420(2, 4, &y, 1, &uv, 4).is_none());
        assert!(to_i420(2, 3, &y, 3, &uv, 4).is_none());
    }
}
