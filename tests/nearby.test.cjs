const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const places = JSON.parse(fs.readFileSync('data/madinah.json')).places;
const script = fs.readFileSync('site.js', 'utf8').replace(/\nsetupInstall\(\);\nstart\(\);\s*$/, '');

test('nearby introduction stays available to assistive technology without taking up layout space', () => {
  const template = fs.readFileSync('templates.html', 'utf8');
  const css = fs.readFileSync('styles.css', 'utf8');
  assert.match(template, /id="nearby-title" class="visually-hidden"/);
  assert.match(template, /id="nearby-instructions" class="visually-hidden"/);
  assert.match(template, /aria-describedby="nearby-instructions"/);
  assert.doesNotMatch(template, /data-action="trip"/);
  assert.match(template, /data-action="map-trip"/);
  assert.match(css, /\.visually-hidden\s*\{[^}]*position:\s*absolute;[^}]*clip:\s*rect\(0, 0, 0, 0\)/s);
});

test('trip preview provides an accessible close control and a full-width map action', () => {
  const template = fs.readFileSync('templates.html', 'utf8');
  const css = fs.readFileSync('styles.css', 'utf8');
  assert.match(template, /data-action="close-trip" aria-label="Close trip preview"/);
  assert.doesNotMatch(template, /data-action="cancel-trip"/);
  assert.match(css, /\.trip-dialog-actions button\s*\{[^}]*width:\s*100%;[^}]*text-align:\s*center;/s);
  assert.doesNotMatch(template, /data-field="trip-parts"/);
  assert.match(template, /mobile browsers support only three intermediate stops/i);
});

class Element {
  constructor() {
    this.children = [];
    this.events = {};
    this.textContent = '';
    this.value = '';
    this.attributes = {};
    this.classes = new Set();
    this.classList = {toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name)};
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  addEventListener(type, handler) { this.events[type] = handler; }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  focus() { this.focused = true; }
  showModal() { this.open = true; }
  close() { this.open = false; this.events.close(); }
  querySelectorAll() { return []; }
}

function setup(geolocation, sourcePlaces = places, options = {}) {
  const fields = Object.fromEntries(['map', 'map-frame', 'origin-status', 'map-origin-status', 'origin-announcement', 'map-origin-announcement', 'tile-status', 'results', 'trip-status', 'map-trip-status', 'trip-progress', 'map-trip-progress', 'map-trip-spinner', 'trip-dialog', 'trip-origin', 'trip-stops', 'trip-dialog-status', 'trip-open-spinner', 'trip-open-progress']
    .map(name => [`[data-field="${name}"]`, new Element()]));
  fields['[data-action="locate"]'] = new Element();
  fields['[data-action="open-map"]'] = new Element();
  fields['[data-action="close-map"]'] = new Element();
  fields['[data-action="zoom-in"]'] = new Element();
  fields['[data-action="zoom-out"]'] = new Element();
  fields['[data-action="map-trip"]'] = new Element();
  fields['[data-action="close-trip"]'] = new Element();
  fields['[data-action="open-trip"]'] = new Element();
  const container = new Element();
  container.querySelector = selector => fields[selector];
  const cardTemplate = {content: {}};
  function makeCard() {
    const item = new Element();
    const elements = Object.fromEntries(['link', 'image', 'placeholder', 'name', 'distance', 'image-note']
      .map(name => [`[data-field="${name}"]`, new Element()]));
    const link = elements['[data-field="link"]'];
    const content = new Element();
    content.append(elements['[data-field="name"]'], elements['[data-field="distance"]'], elements['[data-field="image-note"]']);
    link.append(elements['[data-field="image"]'], elements['[data-field="placeholder"]'], content);
    elements['[data-field="image"]'].hidden = true;
    item.append(link);
    item.querySelector = selector => elements[selector];
    return item;
  }
  const markers = [];
  const map = {
    events: {},
    setView(center, zoom, settings) {
      this.lastView = {center, zoom};
      if (options.realisticMap) {
        this.center = Array.isArray(center) ? {lat: center[0], lng: center[1]} : center;
        this.zoom = zoom;
        this.settings = settings;
        this.events['moveend zoomend']?.();
        this.events['zoomend moveend']?.();
      }
      return this;
    },
    getZoom() { return options.realisticMap ? this.zoom : 12; },
    getMinZoom() { return 0; },
    getMaxZoom() { return 19; },
    zoomIn() { this.zoom = this.getZoom() + 1; },
    zoomOut() { this.zoom = this.getZoom() - 1; },
    getCenter() { return options.realisticMap ? this.center : {lat: 24.5, lng: 39.6}; },
    invalidateSize() { this.resized = (this.resized || 0) + 1; },
    on(name, fn) { this.events[name] = fn; return this; },
    removeLayer() {}
  };
  const layer = () => ({
    events: {},
    addTo() { return this; },
    on(name, fn) { this.events[name] = fn; return this; },
    bindTooltip(content, options) { this.tooltip = {content, options, getElement: () => null, update() { this.updated = true; }}; return this; },
    getTooltip() { return this.tooltip; }
  });
  const tiles = layer();
  const L = {
    map: () => map,
    tileLayer: () => tiles,
    divIcon: () => ({}),
    circleMarker: layer,
    marker(coordinates, options) {
      const marker = layer();
      marker.title = options.title;
      marker.coordinates = coordinates;
      markers.push(marker);
      return marker;
    }
  };
  const opened = [];
  const navigated = [];
  const documentEvents = {};
  const windowEvents = {};
  const timers = [];
  const animationFrames = [];
  const context = vm.createContext({
    L, URL, URLSearchParams, navigator: {geolocation},
    window: {
      open: (...args) => opened.push(args), location: {assign: url => navigated.push(url)},
      requestAnimationFrame: callback => options.deferFrames ? animationFrames.push(callback) : callback(),
      addEventListener: (type, handler) => { windowEvents[type] = handler; },
      setTimeout: callback => { timers.push(callback); }
    },
    document: {
      body: new Element(),
      documentElement: new Element(),
      addEventListener: (type, handler) => { documentEvents[type] = handler; },
      importNode: content => content === cardTemplate.content ? makeCard() : new Element(),
      createElement: () => new Element(),
      createDocumentFragment: () => new Element()
    }
  });
  vm.runInContext(script, context);
  context.testLanguage = options.language || 'en';
  context.testLocale = JSON.parse(fs.readFileSync(`locales/${context.testLanguage}.json`));
  vm.runInContext('locale = testLocale; language = testLanguage; rtl = testLanguage !== "en"', context);
  context.renderNearby(container, {content: {}}, cardTemplate, sourcePlaces.map(place => ({destination: 'madinah', ...place})));
  return {context, fields, map, tiles, markers, opened, navigated, documentEvents, windowEvents, timers, animationFrames};
}

function tripChoices(fields) {
  return fields['[data-field="trip-stops"]'].children[0].children.map(item => ({
    checkbox: item.children[0].children[0],
    name: item.children[0].children[1].textContent
  }));
}

function chooseFirst(fields, count) {
  for (const [index, choice] of tripChoices(fields).entries()) {
    choice.checkbox.checked = index < count;
    choice.checkbox.events.change();
  }
}

test('supplied locations exclude Tooba and validate coordinate pairs', () => {
  const mapped = places.filter(place => place.latitude !== undefined);
  assert.equal(mapped.length, 27);
  assert.equal(places.find(place => place.slug === 'tooba').latitude, undefined);
  const expected = [
    ['quba', 24.439391, 39.617301], ['jummah', 24.445500, 39.615288],
    ['qiblatain', 24.484122, 39.578956], ['ghamama', 24.465765, 39.606981],
    ['saqia', 24.460843, 39.600129], ['umar', 24.464259, 39.606682],
    ['kab-ashraf', 24.418735, 39.633598], ['shaykhain', 24.505694, 39.718665],
    ['uhud', 24.521770, 39.626006], ['ruma', 24.502072, 39.612284],
    ['fasih', 24.509994, 39.612860], ['rayah', 24.480303, 39.603433],
    ['sabah', 24.476696, 39.596239], ['fath', 24.477839, 39.595611],
    ['utban', 24.446456, 39.620025], ['banu-unaif', 24.435684, 39.615452],
    ['mustarah', 24.473204, 39.597243], ['abuzar-ghifari', 24.475697, 39.614533],
    ['ijaba', 24.471927, 39.618423], ['banu-zafar', 24.467610, 39.621740],
    ['al-sabq', 24.473303, 39.604986], ['saqifah-bani-saedah', 24.470285, 39.606793],
    ['minarteen', 24.455437, 39.593489], ['ares-well', 24.438895, 39.616645],
    ['uthman-farm-well', 24.494549, 39.578566], ['ghars-well', 24.445028, 39.627196],
    ['khaake-shifa', 24.448060, 39.623774]
  ];
  assert.deepEqual(mapped.map(({slug, latitude, longitude}) => [slug, latitude, longitude]), expected);
  assert.deepEqual(mapped.slice(0, 17).map(place => place.mapUrl), [
    'https://maps.app.goo.gl/SH9X9YQdMf5zYoNH7', 'https://maps.app.goo.gl/u8TGoWEyUQp3eMUp8',
    'https://maps.app.goo.gl/FniuW7U3XhHsnriS9', 'https://maps.app.goo.gl/6FNSMnKMmpZGmiwS6',
    'https://maps.app.goo.gl/4WcJY2xV8i1d1fHT9', 'https://maps.app.goo.gl/4a4qVUa49Le6cQnAA',
    'https://maps.app.goo.gl/BCspXKzvBEVFChHy8', 'https://maps.app.goo.gl/Bvg6KFKvweJ4NaaU7',
    'https://maps.app.goo.gl/9iXEReg7LvvTQdqU9', 'https://maps.app.goo.gl/SaisKPuBdzHKNkVr8',
    'https://maps.app.goo.gl/A6F8JfAfKWPEUQxc6', 'https://maps.app.goo.gl/KcWNNMFRQTv7zPPo9',
    'https://maps.app.goo.gl/iuy5qYSdj69uD7B6A', 'https://maps.app.goo.gl/FQccRvXhehsB4b8D7',
    'https://maps.app.goo.gl/58oY6e86PCrm3BU66', 'https://maps.app.goo.gl/kAi9KiVJ9TmNNdgq6',
    'https://maps.app.goo.gl/htubBMwxPwy3X4Ld8'
  ]);
  const {context} = setup();
  assert.equal(context.validCoordinates(90, 0), false);
  assert.equal(context.validCoordinates(0, 181), false);
  assert.ok(Math.abs(context.straightLineKm({latitude: 0, longitude: 0}, {latitude: 0, longitude: 1}) - 111.2) < 0.1);
});

test('pins open supplied maps links while nearby results open place descriptions', () => {
  const {context, fields, map, markers, opened} = setup();
  assert.equal(markers.length, 27);
  assert.equal(markers[0].tooltip.content.textContent, 'Masjid Quba');
  assert.equal(markers[0].tooltip.options.permanent, true);
  assert.equal(fields['[data-field="results"]'].children.length, 0);
  markers[0].events.click();
  assert.equal(opened[0][0], 'https://maps.app.goo.gl/SH9X9YQdMf5zYoNH7');
  assert.deepEqual(opened[0].slice(1), ['_blank', 'noopener,noreferrer']);
  map.events.click({latlng: {lat: 24.439391, lng: 39.617301}});
  const results = fields['[data-field="results"]'];
  assert.equal(results.children[0].children.length, 20);
  const first = results.children[0].children[0].children[0];
  assert.match(first.attributes['aria-label'], /Masjid Quba — 0.0 km straight-line/);
  assert.equal(first.href, 'place.html?destination=madinah&place=quba');
  assert.equal(new URL(first.href, 'https://example.com/ziyarat/').href, 'https://example.com/ziyarat/place.html?destination=madinah&place=quba');
  assert.match(first.attributes['aria-label'], /view place/);
  assert.equal(first.children[0].src, 'assets/images/MED-QUBA.jpg');
  assert.equal(first.children[0].alt, '');
  assert.equal(first.children[1].hidden, true);
  assert.equal(first.children[2].children[0].textContent, 'Masjid Quba');
  assert.equal(first.children[2].children[1].textContent, '0.0 km straight-line');
  const mapElement = fields['[data-field="map"]'];
  mapElement.events.keydown({target: mapElement, key: 'Enter', preventDefault() {}});
  const nearest = places.filter(place => place.latitude !== undefined)
    .map(place => ({place, distance: context.straightLineKm({latitude: 24.5, longitude: 39.6}, place)}))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 20).map(({place}) => place.name);
  assert.deepEqual(results.children[0].children.map(item => item.children[0].children[2].children[0].textContent), nearest);
  markers[0].events.click();
  assert.equal(opened[1][0], opened[0][0]);
  const mapped = places.filter(place => place.latitude !== undefined);
  for (const [index, marker] of markers.entries()) marker.events.click();
  assert.deepEqual(opened.slice(2).map(args => args[0]), mapped.map(place => place.mapUrl));
  assert.throws(() => setupWithInvalidMapUrl(), /Google Maps HTTPS link/);
});

test('nearby place descriptions use unique location codes and stable slugs', () => {
  const adjusted = places.map(place => place.sourceCode === 'MED-QUBA' ? {...place, name: 'Renamed place', slug: 'renamed-place'} : place).reverse();
  const {fields, map} = setup(undefined, adjusted);
  map.events.click({latlng: {lat: 24.439391, lng: 39.617301}});
  const first = fields['[data-field="results"]'].children[0].children[0].children[0];
  assert.equal(first.href, 'place.html?destination=madinah&place=renamed-place');
  assert.match(first.attributes['aria-label'], /^Renamed place/);
  assert.throws(() => setup(undefined, [{...places[0], sourceCode: undefined}]), /Missing location code/);
  assert.throws(() => setup(undefined, [places[0], {...places[1], sourceCode: places[0].sourceCode}]), /duplicate location code/);
});

test('nearby cards show eligible place photos and clear placeholders without card credits', () => {
  const source = ['MED-QUBA', 'MED-JUMMA', 'MED-UMAR'].map(code => places.find(place => place.sourceCode === code));
  const {fields, map} = setup(undefined, source);
  map.events.click({latlng: {lat: 24.439391, lng: 39.617301}});
  const cards = fields['[data-field="results"]'].children[0].children;
  assert.equal(cards.length, 3);
  const card = name => cards.find(item => item.children[0].children[2].children[0].textContent === name).children[0];
  const quba = card(source[0].name);
  assert.equal(quba.children[0].src, source[0].image.src);
  assert.equal(quba.children[0].hidden, false);
  const credited = card(source[1].name);
  assert.equal(credited.children[0].hidden, true);
  assert.equal(credited.children[2].children[2].textContent, 'Photo on place page');
  const missing = card(source[2].name);
  assert.equal(missing.children[0].hidden, true);
  assert.equal(missing.children[2].children[2].textContent, 'Image coming soon');
  assert.throws(() => setup(undefined, [{...source[0], image: {...source[0].image, src: 'https://example.com/image.jpg'}}]), /Invalid local image/);
});

test('nearby cards fall back when a place photo fails', () => {
  const place = places.find(item => item.sourceCode === 'MED-QUBA');
  const {fields, map} = setup(undefined, [place]);
  map.events.click({latlng: {lat: place.latitude, lng: place.longitude}});
  const link = fields['[data-field="results"]'].children[0].children[0].children[0];
  assert.equal(link.children[0].hidden, false);
  assert.equal(link.children[1].hidden, true);
  link.children[0].events.error();
  assert.equal(link.children[0].hidden, true);
  assert.equal(link.children[1].hidden, false);
  assert.equal(link.children[2].children[2].textContent, 'Image unavailable');
});

test('nearby cards use Urdu names, distance and placeholder text', () => {
  const source = places.find(place => place.sourceCode === 'MED-UMAR');
  const {fields, map} = setup(undefined, [source], {language: 'ur'});
  const ur = JSON.parse(fs.readFileSync('locales/ur.json'));
  map.events.click({latlng: {lat: source.latitude, lng: source.longitude}});
  const link = fields['[data-field="results"]'].children[0].children[0].children[0];
  assert.equal(link.children[2].children[0].textContent, source.urduName);
  assert.match(link.children[2].children[1].textContent, /\u20680\.0\u2069/);
  assert.equal(link.children[2].children[2].textContent, ur.imageSoon);
  assert.match(link.attributes['aria-label'], /0\.0/);
});

test('all available destinations appear on the map with their own routes and trip stops', () => {
  const destinations = JSON.parse(fs.readFileSync('data/destinations.json'))
    .map(id => JSON.parse(fs.readFileSync(`data/${id}.json`)));
  const combined = setup().context.nearbyPlaces(destinations);
  const {fields, map, markers, opened, navigated} = setup(undefined, combined);
  const mapped = combined.filter(place => place.latitude !== undefined);
  assert.equal(markers.length, 50);
  assert.equal(mapped[0].destination, 'madinah');
  assert.equal(mapped.filter(place => place.destination === 'makkah').length, 17);
  assert.equal(mapped.filter(place => place.destination === 'badr').length, 6);
  assert.ok(!mapped.some(place => place.sourceCode === 'MED-TOOBA'));
  for (const [index, place] of mapped.entries()) {
    assert.deepEqual(Array.from(markers[index].coordinates), [place.latitude, place.longitude]);
    markers[index].events.click();
    assert.equal(opened[index][0], place.mapUrl);
  }
  for (const code of ['MAK-HIRA', 'BDR-ANAS-BIN-MALIK']) {
    const place = mapped.find(item => item.sourceCode === code);
    map.events.click({latlng: {lat: place.latitude, lng: place.longitude}});
    const first = fields['[data-field="results"]'].children[0].children[0].children[0];
    assert.equal(first.href, `place.html?destination=${place.destination}&place=${place.slug}`);
    fields['[data-action="map-trip"]'].events.click();
    const stops = tripChoices(fields);
    assert.equal(stops[0].name, place.name);
    chooseFirst(fields, 4);
    fields['[data-action="open-trip"]'].events.click();
    const route = new URL(navigated.at(-1));
    assert.equal(route.searchParams.get('origin'), `${place.latitude},${place.longitude}`);
    fields['[data-action="close-trip"]'].events.click();
  }
  assert.throws(() => setup(undefined, [{...places[0], destination: '../makkah'}]), /Invalid place destination/);
});

test('current location is requested on entry and populates nearby results', () => {
  let success;
  let failure;
  let options;
  const {fields, map} = setup({getCurrentPosition(ok, fail, opts) { success = ok; failure = fail; options = opts; }});
  assert.match(fields['[data-field="origin-status"]'].textContent, /Requesting/);
  assert.equal(options.maximumAge, 0);
  success({coords: {latitude: 24.439391, longitude: 39.617301}});
  assert.equal(fields['[data-field="origin-status"]'].textContent, '');
  assert.match(fields['[data-field="origin-announcement"]'].textContent, /Current location/);
  assert.equal(fields['[data-field="results"]'].children[0].children[0].children[0].href, 'place.html?destination=madinah&place=quba');

  const pending = setup({getCurrentPosition(ok, fail) { success = ok; failure = fail; }});
  pending.map.events.click({latlng: {lat: 24.4, lng: 39.6}});
  success({coords: {latitude: 24.5, longitude: 39.7}});
  failure({code: 1});
  assert.match(pending.fields['[data-field="origin-announcement"]'].textContent, /Selected location: 24.40000/);
  const denied = setup({getCurrentPosition(ok, fail) { fail({code: 1}); }});
  assert.match(denied.fields['[data-field="origin-status"]'].textContent, /denied.*map/i);
  denied.map.events.click({latlng: {lat: 24.439391, lng: 39.617301}});
  assert.equal(denied.fields['[data-field="results"]'].children[0].children.length, 20);
  assert.match(setup().fields['[data-field="origin-status"]'].textContent, /unavailable.*map/i);
});

test('trip greedily orders selected visits', () => {
  const {context} = setup();
  const origin = {latitude: 0, longitude: 0};
  const candidates = [1, 2, -1.2, 3, -1.3, 5].map(longitude => ({latitude: 0, longitude}));
  const stops = context.nearestTripPlaces(origin, candidates);
  assert.deepEqual(Array.from(stops, stop => stop.longitude), [1, 2, 3, 5, -1.2, -1.3]);
  const url = new URL(context.tripDirectionsUrl(origin, stops.slice(0, 4)));
  assert.equal(url.searchParams.get('origin'), '0,0');
  assert.equal(url.searchParams.get('waypoints'), '0,1|0,2|0,3');
  assert.equal(url.searchParams.get('destination'), '0,5');
  assert.match(url.href, /%7C/);
});

test('nine selectable places generate a single directions URL', () => {
  const {context, fields, map, navigated} = setup();
  const origin = {latitude: 24.5, longitude: 39.7};
  map.events.click({latlng: {lat: origin.latitude, lng: origin.longitude}});
  fields['[data-action="map-trip"]'].events.click();
  const choices = tripChoices(fields);
  assert.equal(choices.length, 9);
  assert.ok(choices.every(choice => choice.checkbox.checked && choice.checkbox.type === 'checkbox'));
  const nearest = places.filter(place => place.latitude !== undefined)
    .sort((a, b) => context.straightLineKm(origin, a) - context.straightLineKm(origin, b)).slice(0, 9);
  const ordered = Array.from(context.nearestTripPlaces(origin, nearest));
  fields['[data-action="open-trip"]'].events.click();
  assert.equal(navigated.length, 1);
  const url = new URL(navigated[0]);
  assert.equal(url.origin, 'https://www.google.com');
  assert.equal(url.pathname, '/maps/dir/');
  assert.equal(url.searchParams.get('api'), '1');
  assert.equal(url.searchParams.get('origin'), `${origin.latitude},${origin.longitude}`);
  const waypoints = url.searchParams.get('waypoints').split('|');
  assert.equal(waypoints.length, 8);
  assert.deepEqual([...waypoints, url.searchParams.get('destination')],
    ordered.map(place => `${place.latitude},${place.longitude}`));
  chooseFirst(fields, 0);
  assert.equal(fields['[data-action="open-trip"]'].disabled, true);
  assert.match(fields['[data-field="trip-dialog-status"]'].textContent, /select at least one/i);
  fields['[data-action="open-trip"]'].events.click();
  assert.equal(navigated.length, 1);
  choices[8].checkbox.checked = true;
  choices[8].checkbox.events.change();
  assert.equal(fields['[data-action="open-trip"]'].disabled, false);
  fields['[data-action="open-trip"]'].events.click();
  const oneStop = new URL(navigated[1]);
  assert.equal(oneStop.searchParams.get('destination'), `${nearest[8].latitude},${nearest[8].longitude}`);
  assert.equal(oneStop.searchParams.has('waypoints'), false);
});

test('trip selector shows fewer than nine when fewer places are available', () => {
  const {fields, map} = setup(undefined, places.slice(0, 2));
  map.events.click({latlng: {lat: 24.5, lng: 39.7}});
  fields['[data-action="map-trip"]'].events.click();
  assert.equal(tripChoices(fields).length, 2);
});

test('single directions URL includes only the selected places', () => {
  const {context, fields, map, navigated, timers} = setup();
  const origin = {latitude: 24.5, longitude: 39.7};
  map.events.click({latlng: {lat: origin.latitude, lng: origin.longitude}});
  fields['[data-action="map-trip"]'].events.click();
  const nearest = places.filter(place => place.latitude !== undefined)
    .sort((a, b) => context.straightLineKm(origin, a) - context.straightLineKm(origin, b)).slice(0, 9);
  const choices = tripChoices(fields);
  for (const indexes of [[0, 2, 4, 6, 8], [0, 1, 2, 3, 5, 6, 7, 8]]) {
    choices.forEach((choice, index) => {
      choice.checkbox.checked = indexes.includes(index);
      choice.checkbox.events.change();
    });
    fields['[data-action="open-trip"]'].events.click();
    const params = new URL(navigated.at(-1)).searchParams;
    const actual = [...(params.get('waypoints')?.split('|') || []), params.get('destination')];
    const expected = context.nearestTripPlaces(origin, indexes.map(index => nearest[index]));
    assert.deepEqual(actual, Array.from(expected, place => `${place.latitude},${place.longitude}`));
    timers.at(-1)();
  }
  assert.equal(navigated.length, 2);
});

test('trip selection and waypoint guidance are localized in Urdu', () => {
  const {context, fields, map} = setup(undefined, places, {language: 'ur'});
  const ur = JSON.parse(fs.readFileSync('locales/ur.json'));
  map.events.click({latlng: {lat: 24.5, lng: 39.7}});
  fields['[data-action="map-trip"]'].events.click();
  assert.match(ur.tripDescription, /موبائل براؤزر.*تین درمیانی پڑاؤ/);
  assert.match(ur.tripDescription, /نظر انداز/);
  const origin = {latitude: 24.5, longitude: 39.7};
  const nearest = places.filter(place => place.latitude !== undefined)
    .sort((a, b) => context.straightLineKm(origin, a) - context.straightLineKm(origin, b))[0];
  assert.equal(tripChoices(fields)[0].name, nearest.urduName);
  chooseFirst(fields, 0);
  assert.equal(fields['[data-field="trip-dialog-status"]'].textContent, ur.tripSelectPlaces);
});

test('trip previews ordered places before opening the route or cancelling', () => {
  let success;
  let failure;
  let options;
  const {fields, navigated, windowEvents, timers} = setup({getCurrentPosition(ok, fail, opts) { success = ok; failure = fail; options = opts; }});
  fields['[data-action="open-map"]'].events.click();
  const button = fields['[data-action="map-trip"]'];
  const status = fields['[data-field="trip-status"]'];
  button.events.click();
  assert.equal(button.disabled, true);
  assert.equal(fields['[data-field="map-trip-spinner"]'].hidden, false);
  assert.match(fields['[data-field="trip-progress"]'].textContent, /planning your trip/i);
  assert.equal(status.textContent, '');
  assert.equal(options.maximumAge, 0);
  success({coords: {latitude: 24.5, longitude: 39.7}});
  assert.equal(button.disabled, false);
  assert.equal(status.textContent, '');
  assert.equal(navigated.length, 0);
  const dialog = fields['[data-field="trip-dialog"]'];
  assert.equal(dialog.open, true);
  assert.match(fields['[data-field="trip-origin"]'].textContent, /current location/);
  const names = tripChoices(fields).map(choice => choice.name);
  const candidates = places.filter(place => place.latitude !== undefined);
  const origin = {latitude: 24.5, longitude: 39.7};
  const context = setup().context;
  const nearest = candidates.sort((a, b) => context.straightLineKm(origin, a) - context.straightLineKm(origin, b)).slice(0, 9);
  assert.deepEqual(names, nearest.map(place => place.name));
  fields['[data-action="close-trip"]'].events.click();
  assert.equal(dialog.open, false);
  assert.equal(button.focused, true);
  assert.equal(navigated.length, 0);
  button.events.click();
  success({coords: {latitude: 24.5, longitude: 39.7}});
  assert.equal(dialog.open, true);
  chooseFirst(fields, 4);
  fields['[data-action="open-trip"]'].events.click();
  assert.equal(navigated.length, 1);
  const route = new URL(navigated[0]);
  assert.equal(route.searchParams.get('origin'), '24.5,39.7');
  assert.equal(route.searchParams.get('waypoints').split('|').length, 3);
  assert.equal(route.searchParams.get('destination'), context.nearestTripPlaces(origin, nearest.slice(0, 4))[3].latitude + ',' + context.nearestTripPlaces(origin, nearest.slice(0, 4))[3].longitude);
  windowEvents.pagehide();
  windowEvents.pageshow();
  assert.equal(button.disabled, false);
  assert.equal(fields['[data-field="map-trip-spinner"]'].hidden, true);
  assert.equal(fields['[data-field="trip-progress"]'].textContent, '');
  timers[0]();
  button.events.click();
  failure({code: 1});
  assert.equal(button.disabled, false);
  assert.equal(fields['[data-field="map-trip-spinner"]'].hidden, true);
  assert.match(status.textContent, /denied.*select a point/i);
  assert.equal(fields['[data-field="map-trip-status"]'].textContent, status.textContent);
  assert.equal(navigated.length, 1);
  button.events.click();
  windowEvents.pagehide();
  success({coords: {latitude: 24.5, longitude: 39.7}});
  assert.equal(navigated.length, 1);
  const unavailable = setup();
  unavailable.fields['[data-action="map-trip"]'].events.click();
  assert.match(unavailable.fields['[data-field="trip-status"]'].textContent, /unavailable/);
});

test('trip prioritizes a manual map selection and the location control switches back', () => {
  const requests = [];
  const {context, fields, map, navigated} = setup({
    getCurrentPosition(ok, fail) { requests.push({ok, fail}); }
  });
  map.events.click({latlng: {lat: 24.4, lng: 39.6}});
  requests[0].ok({coords: {latitude: 24.5, longitude: 39.7}});
  fields['[data-action="map-trip"]'].events.click();
  assert.equal(requests.length, 1);
  assert.match(fields['[data-field="trip-origin"]'].textContent, /selected map location/);
  const origin = {latitude: 24.4, longitude: 39.6};
  const nearest = places.filter(place => place.latitude !== undefined)
    .sort((a, b) => context.straightLineKm(origin, a) - context.straightLineKm(origin, b)).slice(0, 9);
  assert.deepEqual(tripChoices(fields).map(choice => choice.name), nearest.map(place => place.name));
  chooseFirst(fields, 4);
  fields['[data-action="open-trip"]'].events.click();
  assert.equal(new URL(navigated[0]).searchParams.get('origin'), '24.4,39.6');
  fields['[data-field="trip-dialog"]'].close();
  fields['[data-action="locate"]'].events.click();
  requests[1].ok({coords: {latitude: 24.5, longitude: 39.7}});
  fields['[data-action="map-trip"]'].events.click();
  assert.equal(requests.length, 3);
  requests[2].ok({coords: {latitude: 24.5, longitude: 39.7}});
  assert.match(fields['[data-field="trip-origin"]'].textContent, /current location/);
  chooseFirst(fields, 4);
  fields['[data-action="open-trip"]'].events.click();
  assert.equal(new URL(navigated[1]).searchParams.get('origin'), '24.5,39.7');
  const unavailable = setup();
  unavailable.map.events.click({latlng: {lat: 24.4, lng: 39.6}});
  unavailable.fields['[data-action="map-trip"]'].events.click();
  assert.equal(unavailable.fields['[data-field="trip-dialog"]'].open, true);
});

test('manual selection made during a trip location request wins even if that request fails', () => {
  for (const outcome of ['ok', 'fail']) {
    const requests = [];
    const {fields, map, navigated} = setup({getCurrentPosition(ok, fail) { requests.push({ok, fail}); }});
    fields['[data-action="map-trip"]'].events.click();
    map.events.click({latlng: {lat: 24.4, lng: 39.6}});
    if (outcome === 'ok') requests[1].ok({coords: {latitude: 24.5, longitude: 39.7}});
    else requests[1].fail({code: 1});
    assert.match(fields['[data-field="trip-origin"]'].textContent, /selected map location/);
    chooseFirst(fields, 4);
    fields['[data-action="open-trip"]'].events.click();
    assert.equal(new URL(navigated[0]).searchParams.get('origin'), '24.4,39.6');
  }
});

test('trip loading resets on app switch or delayed handoff, without cancelling location prompts', () => {
  let success;
  const {context, fields, documentEvents, timers} = setup({
    getCurrentPosition(ok) { success = ok; }
  });
  const button = fields['[data-action="map-trip"]'];
  button.events.click();
  context.document.visibilityState = 'hidden';
  documentEvents.visibilitychange();
  assert.equal(button.disabled, true);
  success({coords: {latitude: 24.5, longitude: 39.7}});
  assert.equal(fields['[data-field="trip-dialog"]'].open, true);
  chooseFirst(fields, 4);
  fields['[data-action="open-trip"]'].events.click();
  assert.equal(fields['[data-field="trip-open-spinner"]'].hidden, false);
  documentEvents.visibilitychange();
  assert.equal(button.disabled, false);
  assert.equal(fields['[data-field="trip-dialog"]'].open, false);
  assert.equal(fields['[data-field="map-trip-spinner"]'].hidden, true);
  button.events.click();
  success({coords: {latitude: 24.5, longitude: 39.7}});
  chooseFirst(fields, 4);
  fields['[data-action="open-trip"]'].events.click();
  timers.at(-1)();
  assert.equal(fields['[data-action="open-trip"]'].disabled, false);
  assert.equal(fields['[data-field="trip-open-spinner"]'].hidden, true);
});

test('map trip confirmation returns focus to the map and reports navigation errors', () => {
  const {context, fields} = setup({
    getCurrentPosition(ok) { ok({coords: {latitude: 24.5, longitude: 39.7}}); }
  });
  const frame = fields['[data-field="map-frame"]'];
  const button = fields['[data-action="map-trip"]'];
  const dialog = fields['[data-field="trip-dialog"]'];
  fields['[data-action="open-map"]'].events.click();
  button.events.click({currentTarget: button});
  assert.equal(frame.open, true);
  assert.equal(dialog.open, true);
  chooseFirst(fields, 4);
  context.window.location.assign = () => { throw new Error('navigation failed'); };
  fields['[data-action="open-trip"]'].events.click();
  assert.match(fields['[data-field="trip-dialog-status"]'].textContent, /could not be opened/i);
  assert.equal(fields['[data-action="open-trip"]'].disabled, false);
  dialog.close();
  assert.equal(frame.open, true);
  assert.equal(button.focused, true);
});

test('trip confirmation returns focus to the map opener if the map was closed during lookup', () => {
  let success;
  const {fields} = setup({getCurrentPosition(ok) { success = ok; }});
  fields['[data-action="open-map"]'].events.click();
  fields['[data-action="map-trip"]'].events.click();
  fields['[data-action="close-map"]'].events.click();
  success({coords: {latitude: 24.5, longitude: 39.7}});
  const opener = fields['[data-action="open-map"]'];
  opener.focused = false;
  fields['[data-action="close-trip"]'].events.click();
  assert.equal(opener.focused, true);
});

function setupWithInvalidMapUrl() {
  const {context} = setup();
  const container = new Element();
  context.renderNearby(container, {content: {}}, {content: {}}, [{...places[0], destination: 'madinah', mapUrl: 'https://example.com/'}]);
}

test('overlapping place labels are hidden and reappear after moving apart', () => {
  const {map, markers} = setup();
  const first = {style: {}, getBoundingClientRect: () => ({left: 0, right: 80, top: 0, bottom: 25})};
  let secondLeft = 40;
  const second = {style: {}, getBoundingClientRect: () => ({left: secondLeft, right: secondLeft + 80, top: 0, bottom: 25})};
  markers[0].tooltip.getElement = () => first;
  markers[1].tooltip.getElement = () => second;
  map.events['zoomend moveend']();
  assert.equal(first.style.visibility, 'visible');
  assert.equal(second.style.visibility, 'hidden');
  secondLeft = 100;
  map.events['zoomend moveend']();
  assert.equal(second.style.visibility, 'visible');
});

test('map view opens as a modal, resizes and restores focus on close and reopen', () => {
  const {context, fields, map, markers} = setup();
  const button = fields['[data-action="open-map"]'];
  const frame = fields['[data-field="map-frame"]'];
  button.events.click();
  assert.equal(frame.open, true);
  assert.equal(context.document.body.classes.has('nearby-map-open'), true);
  assert.equal(context.document.documentElement.classes.has('nearby-map-open'), true);
  assert.equal(map.resized, 1);
  assert.ok(markers.every(marker => marker.tooltip.updated));
  assert.deepEqual(map.lastView, {center: {lat: 24.5, lng: 39.6}, zoom: 12});
  fields['[data-action="close-map"]'].events.click();
  assert.equal(frame.open, false);
  assert.equal(context.document.body.classes.has('nearby-map-open'), false);
  assert.equal(context.document.documentElement.classes.has('nearby-map-open'), false);
  assert.equal(button.focused, true);
  button.events.click();
  assert.equal(map.resized, 2);
  assert.deepEqual(map.lastView, {center: {lat: 24.5, lng: 39.6}, zoom: 12});
});

test('map zoom controls change zoom and disable at map limits', () => {
  const {fields, map} = setup(undefined, places, {realisticMap: true});
  const zoomIn = fields['[data-action="zoom-in"]'];
  const zoomOut = fields['[data-action="zoom-out"]'];
  zoomIn.events.click();
  assert.equal(map.getZoom(), 13);
  zoomOut.events.click();
  assert.equal(map.getZoom(), 12);
  map.zoom = 19;
  map.events.zoomend();
  assert.equal(zoomIn.disabled, true);
  assert.equal(zoomOut.disabled, false);
  map.zoom = 0;
  map.events.zoomend();
  assert.equal(zoomIn.disabled, false);
  assert.equal(zoomOut.disabled, true);
});

test('map coordinates stay left-to-right while Urdu labels remain right-to-left', () => {
  const css = fs.readFileSync('styles.css', 'utf8');
  assert.match(css, /\.nearby-map\s*\{[^}]*direction:\s*ltr;/s);
  assert.match(css, /\[dir="rtl"\] \.nearby-map \.nearby-place-label,\s*\[dir="rtl"\] \.nearby-map \.nearby-origin-label\s*\{[^}]*direction:\s*rtl;/s);
});

test('a pending resize cannot restore an older view over a newly selected origin', () => {
  const requests = [];
  const {context, fields, map, navigated, animationFrames} = setup({
    getCurrentPosition(ok, fail) { requests.push({ok, fail}); }
  }, places, {realisticMap: true, deferFrames: true});
  fields['[data-action="open-map"]'].events.click();
  map.events.click({latlng: {lat: 24.4, lng: 39.6}});
  requests[0].ok({coords: {latitude: 51.5, longitude: -0.1}});
  while (animationFrames.length) animationFrames.shift()();
  assert.equal(map.getCenter().lat, 24.4);
  assert.equal(map.getCenter().lng, 39.6);
  assert.equal(map.settings.animate, false);
  fields['[data-action="close-map"]'].events.click();
  fields['[data-action="open-map"]'].events.click();
  while (animationFrames.length) animationFrames.shift()();
  assert.equal(map.getCenter().lat, 24.4);
  assert.equal(map.getCenter().lng, 39.6);
  fields['[data-action="map-trip"]'].events.click();
  assert.equal(requests.length, 1);
  assert.match(fields['[data-field="trip-origin"]'].textContent, /selected map location/);
  const origin = {latitude: 24.4, longitude: 39.6};
  const expected = places.filter(place => place.latitude !== undefined)
    .sort((a, b) => context.straightLineKm(origin, a) - context.straightLineKm(origin, b)).slice(0, 9);
  assert.deepEqual(tripChoices(fields).map(choice => choice.name), expected.map(place => place.name));
  chooseFirst(fields, 4);
  fields['[data-action="open-trip"]'].events.click();
  assert.equal(new URL(navigated[0]).searchParams.get('origin'), '24.4,39.6');
});

test('geolocation errors preserve manual fallback and a stale response cannot override it', () => {
  let success;
  let failure;
  const {fields, map, tiles} = setup({getCurrentPosition(ok, fail) { success = ok; failure = fail; }});
  const locate = fields['[data-action="locate"]'];
  locate.events.click();
  failure({code: 1});
  assert.match(fields['[data-field="origin-status"]'].textContent, /denied.*map/i);
  locate.events.click();
  map.events.click({latlng: {lat: 24.4, lng: 39.6}});
  success({coords: {latitude: 1, longitude: 2}});
  assert.match(fields['[data-field="origin-announcement"]'].textContent, /24.40000, 39.60000/);
  tiles.events.tileerror();
  assert.match(fields['[data-field="tile-status"]'].textContent, /could not be loaded/);
  const unavailable = setup();
  unavailable.fields['[data-action="locate"]'].events.click();
  assert.match(unavailable.fields['[data-field="origin-status"]'].textContent, /unavailable/);
  locate.events.click();
  success({coords: {latitude: 24.5, longitude: 39.7}});
  assert.match(fields['[data-field="origin-announcement"]'].textContent, /Current location: 24.50000, 39.70000/);
});
