"""Export formats."""
from ve import render as R


def test_formats():
    assert R.CODECS["webm"]["ext"] == ".webm" and R.CODECS["gif"]["noaudio"]
    for key, codec in R.CODECS.items():
        assert codec["ext"].startswith(".") and codec["label"]
