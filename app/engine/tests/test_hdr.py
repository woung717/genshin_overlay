"""Pure-numpy scRGB HDR helpers: SDR white scaling, tone shoulder, sRGB, bytes."""
from __future__ import annotations

import pathlib
import sys

import numpy as np
import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

import hdr  # noqa: E402


def test_sdr_white_constants_and_raw_conversion():
    assert hdr.DEFAULT_SDR_WHITE_NITS == 80.0
    assert hdr.MIN_SDR_WHITE_NITS == 80.0
    assert hdr.MAX_SDR_WHITE_NITS == 1000.0
    assert hdr.sdr_white_level_from_windows_raw(0) == 80.0
    assert hdr.sdr_white_level_from_windows_raw(1000) == pytest.approx(80.0)
    assert hdr.sdr_white_level_from_windows_raw(4000) == pytest.approx(320.0)
    assert hdr.sdr_white_level_from_windows_raw(12500) == pytest.approx(1000.0)
    assert hdr.sdr_white_level_from_windows_raw(50000) == 1000.0
    assert hdr.sdr_white_level_from_windows_raw(500) == 80.0  # clamped to min
    assert hdr.sdr_white_level_from_windows_raw(-10) == 80.0
    assert hdr.sdr_white_level_from_windows_raw(None) == 80.0
    assert hdr.sdr_white_level_from_windows_raw(float("nan")) == 80.0
    assert hdr.sanitize_sdr_white_nits(0) == 80.0
    assert hdr.sanitize_sdr_white_nits(160) == 160.0
    assert hdr.sanitize_sdr_white_nits(5000) == 1000.0


def test_tonemap_linear_range_and_smooth_shoulder():
    # [0, 0.85] stays strictly linear at 80 nits.
    for value in (0.0, 0.1, 0.25, 0.5, 0.75, 0.85):
        assert hdr.tonemap_linear_channel(value, 80.0) == pytest.approx(value, abs=1e-6)
    # 1.0 linear -> d=0.15 -> 0.85 + 0.15*0.5 = 0.925 (not hard clip to 1)
    assert hdr.tonemap_linear_channel(1.0, 80.0) == pytest.approx(0.925, abs=1e-5)
    assert hdr.tonemap_linear_channel(2.0, 80.0) > hdr.tonemap_linear_channel(1.0, 80.0)
    assert hdr.tonemap_linear_channel(100.0, 80.0) <= 1.0
    # C1 continuity around the 0.85 knee.
    eps = 1e-4
    slope = (hdr.tonemap_linear_channel(0.85 + eps, 80.0)
             - hdr.tonemap_linear_channel(0.85, 80.0)) / eps
    assert slope == pytest.approx(1.0, abs=2e-2)


def test_tonemap_known_srgb_and_sdr_white_scaling():
    # Linear 0.5 at 80 nits -> sRGB ~188 (0.735 * 255).
    assert hdr.tonemap_channel_u8(0.5, 80.0) == 188
    assert hdr.tonemap_channel(0.5, 80.0) == pytest.approx(0.7353569, abs=1e-4)
    # scRGB 1.0 on a 160-nit SDR desktop scales to 0.5 -> ~188 sRGB as well.
    assert hdr.tonemap_linear_channel(1.0, 160.0) == pytest.approx(0.5, abs=1e-5)
    assert hdr.tonemap_channel_u8(1.0, 160.0) == 188
    # 1.0 linear at 80 nits goes through the highlight shoulder -> ~246.
    val = hdr.tonemap_channel_u8(1.0, 80.0)
    assert 240 <= val <= 252
    assert val == hdr.linear_to_srgb_u8(hdr.tonemap_linear_channel(1.0, 80.0))
    # Higher SDR white level dims linear scRGB highlights more.
    assert hdr.tonemap_linear_channel(0.8, 160.0) == pytest.approx(0.4, abs=1e-5)
    assert hdr.tonemap_channel_u8(0.8, 160.0) < hdr.tonemap_channel_u8(0.8, 80.0)


def test_tonemap_channel_handles_invalid_values_safely():
    for bad in (float("nan"), -1.0, -1e9, float("-inf")):
        assert hdr.tonemap_linear_channel(bad, 80.0) == 0.0
        assert hdr.tonemap_channel(bad, 80.0) == 0.0
        assert hdr.tonemap_channel_u8(bad, 80.0) == 0
    assert hdr.tonemap_linear_channel(float("inf"), 80.0) == pytest.approx(1.0, abs=1e-5)
    assert hdr.tonemap_channel_u8(float("inf"), 80.0) == 255
    assert hdr.tonemap_linear_channel(1e30, 80.0) <= 1.0
    arr = np.array([float("nan"), -1.0, float("inf"), 0.5, 1.0], np.float32)
    out = hdr.tonemap_linear_channel(arr, 80.0)
    assert out.shape == arr.shape and np.isfinite(out).all()
    assert out.min() >= 0.0 and out.max() <= 1.0
    assert np.isfinite(hdr.tonemap_channel(arr, 80.0)).all()


def test_vectorized_float_array_to_bgr_and_bgra():
    rgba = np.zeros((2, 3, 4), np.float16)
    rgba[..., 0] = 0.5   # R
    rgba[..., 1] = 1.0   # G
    rgba[..., 2] = 0.0   # B
    rgba[..., 3] = 1.0   # A
    bgr = hdr.tonemap_rgba16f_to_bgr(rgba, sdr_white_nits=80.0)
    assert bgr.shape == (2, 3, 3) and bgr.dtype == np.uint8
    assert bgr[..., 0].tolist() == [[0] * 3] * 2       # B channel = 0
    assert bgr[..., 1].tolist() == [[246] * 3] * 2     # G channel ~246
    assert bgr[..., 2].tolist() == [[188] * 3] * 2     # R channel 188
    bgra = hdr.tonemap_rgba16f_to_bgra(rgba, sdr_white_nits=80.0)
    assert bgra.shape == (2, 3, 4) and bgra.dtype == np.uint8
    assert np.array_equal(bgra[..., :3], bgr)
    assert np.all(bgra[..., 3] == 255)
    assert np.array_equal(hdr.tonemap_rgba16f_to_bgra8(rgba), bgra)
    # sdr white scaling at 160: linear 1.0 -> 188.
    scaled = hdr.tonemap_rgba16f_to_bgr(rgba, sdr_white_nits=160.0)
    assert scaled[0, 0, 1] == 188


def test_vectorized_raw_bytes_with_row_pitch_and_invalid_inputs():
    rgba = np.zeros((2, 3, 4), np.float16)
    rgba[..., 0] = 0.25
    rgba[..., 1] = 0.5
    rgba[..., 2] = 0.75
    rgba[..., 3] = 1.0
    expected_bgr = hdr.tonemap_rgba16f_to_bgr(rgba)
    raw = rgba.astype("<f2").tobytes()
    direct = hdr.tonemap_rgba16f_to_bgr(raw, width=3, height=2)
    assert np.array_equal(direct, expected_bgr)
    direct_bgra = hdr.tonemap_rgba16f_to_bgra(raw, 3, 2)
    assert np.array_equal(direct_bgra, hdr.tonemap_rgba16f_to_bgra(rgba))

    # Row pitch with trailing padding bytes per row.
    width, height = 3, 2
    pitch = width * 8 + 12
    padded = bytearray(b"\x7f" * (height * pitch))
    for y in range(height):
        row = rgba[y].astype("<f2").tobytes()
        padded[y * pitch:y * pitch + len(row)] = row
    got = hdr.tonemap_rgba16f_to_bgr(bytes(padded), width=width, height=height,
                                     row_pitch=pitch)
    assert np.array_equal(got, expected_bgr)
    # Last-row padding may be omitted as long as active pixels exist.
    trimmed = bytes(padded[:(height - 1) * pitch + width * 8])
    assert np.array_equal(
        hdr.tonemap_rgba16f_to_bgr(trimmed, width=width, height=height, row_pitch=pitch),
        expected_bgr)
    # Dict packet convenience.
    packet = {"data": raw, "width": 3, "height": 2, "row_pitch": 24}
    assert np.array_equal(hdr.tonemap_rgba16f_to_bgr(packet), expected_bgr)

    with pytest.raises(ValueError):
        hdr.tonemap_rgba16f_to_bgr(raw, width=3, height=2, row_pitch=23)
    with pytest.raises(ValueError):
        hdr.tonemap_rgba16f_to_bgr(raw[:16], width=3, height=2)
    with pytest.raises(ValueError):
        hdr.tonemap_rgba16f_to_bgr(raw)  # missing width/height for bytes
    with pytest.raises(ValueError):
        hdr.tonemap_rgba16f_to_bgr(rgba, width=4, height=2)


def test_vectorized_array_sanitizes_nan_inf_negative():
    rgba = np.zeros((2, 2, 4), np.float32)
    rgba[0, 0] = [float("nan"), float("inf"), -5.0, 1.0]
    rgba[0, 1] = [0.5, 0.25, 0.75, 1.0]
    rgba[1] = [0.0, 0.0, 0.0, 1.0]
    out = hdr.tonemap_rgba16f_to_bgra(rgba, sdr_white_nits=80.0)
    assert out.shape == (2, 2, 4) and out.dtype == np.uint8
    # BGR: B=nan->0, G=inf->255, R=negative->0
    assert out[0, 0, 0] == 0 and out[0, 0, 1] == 255 and out[0, 0, 2] == 0
    assert np.all(out[..., 3] == 255)
