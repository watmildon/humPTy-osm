from models.bounding_box import BoundingBox


class BoundingBoxCollection:
    def __init__(self, bbs: list[BoundingBox]):
        self._bbs = tuple(bbs)

    @property
    def bounds(self) -> tuple[float, float, float, float]:
        return (
            min(bb.minlat for bb in self._bbs),
            min(bb.minlon for bb in self._bbs),
            max(bb.maxlat for bb in self._bbs),
            max(bb.maxlon for bb in self._bbs),
        )

    def contains(self, latLng: tuple[float, float]) -> bool:
        lat, lon = latLng
        return any(bb.minlat <= lat <= bb.maxlat and bb.minlon <= lon <= bb.maxlon for bb in self._bbs)
