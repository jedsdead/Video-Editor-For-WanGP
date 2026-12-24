"""Make a picture: only image models."""
from ve import picgen as PG


def test_image_models():
    assert PG.is_image_model({"image_outputs": True})
    assert not PG.is_image_model({"fps": 24})
