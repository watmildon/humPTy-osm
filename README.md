# HumPTy-osm
<img width="1147" height="865" alt="image" src="https://github.com/user-attachments/assets/737c29b3-b029-4bc2-9e38-c8f846cc6d07" />

**Put OpenStreetMap bus, trolleybus and tram routes together again.** You pick the roads
and the stops. We work out the path, the order and the roles.

**[Try it: watmildon.github.io/humPTy-osm](https://watmildon.github.io/humPTy-osm/)**


## How to use it

Enter the ID of a route relation and press **Load**. Don't know the ID? Zoom in on the map, press **Find routes in this view** and pick one from the list.

Click a road to add it to the route or take it off, and click a stop to do the same. After every change we recheck the route for possible errors. Right-click a road on the route to make it the start or the
end.

When it looks right, press **Finish editing** to review your changes, then **Upload to OSM**. You
can also **Download .osc** and open the change in JOSM instead.

## What's different from OSM Relatify

HumPTy-osm is forked from [OSM Relatify](https://github.com/Zaczero/osm-relatify) by Kamil
Monicz. It started as a port to the browser and has since gone its own way, so please send 
bugs here, not to the original. Here is a non-exhaustive list of features and architecture changes:

* Runs entirely in your browser.
* Find routes on the map instead of looking up relation IDs
* Specify your own Overpass or Postpass instance to get data from
* Sessions saved in local storage so refreshes and poweroutages don't lose work
* Undo/Redo stack
* No logging in until you need it (upload)
* No time limit on the analysis engine, complex routes can complete checking

## Credits

Map by [MapLibre GL JS](https://maplibre.org/). Pins and icons from
[Pinhead](https://pinhead.ink/). Map data ©
[OpenStreetMap contributors](https://www.openstreetmap.org/copyright).

Working on the code or running your own copy? See [DEVELOPING.md](DEVELOPING.md).

## License

AGPL-3.0, the same as the original; see [LICENSE](LICENSE). Third-party licences are listed in
[DEVELOPING.md](DEVELOPING.md#third-party-code).
