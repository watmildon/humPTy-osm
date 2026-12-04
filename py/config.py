import secrets

VERSION = '0.1.0'
CREATED_BY = f'osm-relatify-js {VERSION}'

DEFAULT_OVERPASS_API_INTERPRETER = 'https://overpass-api.de/api/interpreter'
DEFAULT_POSTPASS_API_INTERPRETER = 'https://postpass.geofabrik.de/api/interpreter'
OSM_API_URL = 'https://api.openstreetmap.org/api'

TAG_MAX_LENGTH = 255

# Multi-fetch calls to the OSM API (used by the Postpass download mode). The ids
# go in the URL, which the API limits to about 8000 characters.
OSM_MULTI_FETCH_SIZE = 500
OSM_MULTI_FETCH_CONCURRENCY = 4

# Route calculation runs on a single thread in the browser.
CALC_ROUTE_TIMEOUT = 5  # seconds

CHANGESET_ID_PLACEHOLDER = f'__CHANGESET_ID_PLACEHOLDER__{secrets.token_urlsafe(8)}__'

DOWNLOAD_RELATION_WAY_BB_EXPAND = 250  # meters
DOWNLOAD_RELATION_GRID_SIZE = 0.01  # degrees
DOWNLOAD_RELATION_GRID_CELL_EXPAND = 0.001  # degrees, only used for internal calculations, not sent to the user

BUS_COLLECTION_SEARCH_AREA = 50  # meters

assert DOWNLOAD_RELATION_GRID_CELL_EXPAND * 111_111 > BUS_COLLECTION_SEARCH_AREA * 2
