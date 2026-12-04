"""Conversion between JSON-compatible data and the application's dataclasses.

Replaces dacite (input) and orjson's dataclass support (output).
"""

from dataclasses import fields, is_dataclass
from enum import Enum

from models.download_history import Cell, DownloadHistory
from models.fetch_relation import (
    FetchRelationBusStop,
    FetchRelationBusStopCollection,
    FetchRelationElement,
    PublicTransport,
)
from models.final_route import FinalRoute, FinalRouteWarning, FinalRouteWay, WarningSeverity
from models.relation_member import RelationMember


def to_jsonable(obj):
    if obj is None or isinstance(obj, (str, bool, int, float)) and not isinstance(obj, Enum):
        return obj
    if isinstance(obj, Enum):
        return obj.value
    if is_dataclass(obj):
        return {f.name: to_jsonable(getattr(obj, f.name)) for f in fields(obj)}
    if isinstance(obj, dict):
        return {str(k): to_jsonable(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple, set, frozenset)):
        return [to_jsonable(v) for v in obj]
    raise TypeError(f'Cannot serialize {type(obj).__name__}')


def _latlng(value) -> tuple[float, float]:
    return (value[0], value[1])


def way_from_dict(d: dict) -> FetchRelationElement:
    return FetchRelationElement(
        id=str(d['id']),
        member=d['member'],
        oneway=d['oneway'],
        roundabout=d['roundabout'],
        nodes=list(d['nodes']),
        latLngs=[_latlng(p) for p in d['latLngs']],
        connectedTo=[str(i) for i in d['connectedTo']],
        turn_in_place_start=d['turn_in_place_start'],
        turn_in_place_end=d['turn_in_place_end'],
        length=d.get('length'),
        midpoint=_latlng(d['midpoint']) if d.get('midpoint') is not None else None,
    )


def bus_stop_from_dict(d: dict | None) -> FetchRelationBusStop | None:
    if d is None:
        return None
    return FetchRelationBusStop(
        id=str(d['id']),
        type=d['type'],
        member=d['member'],
        latLng=_latlng(d['latLng']),
        tags=d['tags'],
        name=d['name'],
        groupName=d['groupName'],
        highway=d['highway'],
        public_transport=PublicTransport(d['public_transport']),
    )


def bus_stop_collection_from_dict(d: dict) -> FetchRelationBusStopCollection:
    return FetchRelationBusStopCollection(
        platform=bus_stop_from_dict(d.get('platform')),
        stop=bus_stop_from_dict(d.get('stop')),
    )


def cell_from_dict(d: dict) -> Cell:
    return Cell(x=int(d['x']), y=int(d['y']))


def download_history_from_dict(d: dict) -> DownloadHistory:
    return DownloadHistory(
        session=d['session'],
        history=tuple(tuple(cell_from_dict(c) for c in cells) for cells in d['history']),
    )


def final_route_from_dict(d: dict) -> FinalRoute:
    def optional_tuple(value, convert):
        return tuple(convert(v) for v in value) if value is not None else None

    return FinalRoute(
        ways=tuple(
            FinalRouteWay(way=way_from_dict(w['way']), reversed_latLngs=w['reversed_latLngs']) for w in d['ways']
        ),
        latLngs=tuple(_latlng(p) for p in d['latLngs']),
        busStops=tuple(bus_stop_collection_from_dict(c) for c in d['busStops']),
        tags=d['tags'],
        extraWaysToUpdate=optional_tuple(d.get('extraWaysToUpdate'), way_from_dict),
        members=optional_tuple(
            d.get('members'),
            lambda m: RelationMember(id=str(m['id']), type=m['type'], role=m['role']),
        ),
        warnings=optional_tuple(
            d.get('warnings'),
            lambda w: FinalRouteWarning(
                severity=WarningSeverity(w['severity']),
                message=w['message'],
                extra=tuple(w.get('extra') or ()),
            ),
        ),
    )
