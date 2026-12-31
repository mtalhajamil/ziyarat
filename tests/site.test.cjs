const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {planSync} = require('../scripts/update-from-sheet.cjs');

const script = fs.readFileSync('site.js', 'utf8');
const configs = Object.fromEntries(['madinah', 'makkah', 'badr', 'taif', 'turkiye'].map(id =>
  [`data/${id}.json`, JSON.parse(fs.readFileSync(`data/${id}.json`))]));
const destinationIds = JSON.parse(fs.readFileSync('data/destinations.json'));
const data = {
  'data/destinations.json': destinationIds.map(id => configs[`data/${id}.json`]),
  'data/madinah.json': configs['data/madinah.json'].places,
  'data/makkah.json': configs['data/makkah.json'].places,
  'data/badr.json': configs['data/badr.json'].places
};

class Element {
  constructor() {
    this.children = [];
    this.fields = {};
    this.events = {};
    this.textContent = '';
    this.dataset = {};
    this.attributes = {};
    this.hidden = false;
    this.classList = {
      values: new Set(),
      add(value) { this.values.add(value); },
      contains(value) { return this.values.has(value); }
    };
  }
  get scrollHeight() { return this._scrollHeight ?? Math.ceil(this.textContent.length / 40) * 20; }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  querySelector(selector) { return this.fields[selector] || null; }
  querySelectorAll() { return []; }
  append(node) { this.children.push(node); }
  replaceChildren(...nodes) { this.children = nodes; }
  addEventListener(type, handler) { this.events[type] = handler; }
  focus() { this.focused = true; }
}

function fragment(kind) {
  const node = new Element();
  const fields = kind === 'destination'
    ? ['name', 'image', 'image-placeholder', 'placeholder-label', 'status', 'country', 'description']
    : ['name', 'image', 'map', 'map-unavailable', 'english', 'urdu', 'arabic', 'image-credit', 'image-source', 'image-license',
      'image-placeholder', 'placeholder-label', 'descriptions', 'description-empty',
      'english-panel', 'urdu-panel', 'arabic-panel',
      'english-more', 'urdu-more', 'arabic-more', 'video'];
  for (const name of fields) node.fields[`[data-field="${name}"]`] = new Element();
  if (kind === 'place') {
    node.fields['.place-preview'] = node;
    node.fields['[data-field="image-credit"]'].hidden = true;
    node.fields['[data-field="map-unavailable"]'].hidden = true;
    node.fields['[data-field="image-placeholder"]'].hidden = true;
    node.fields['[data-field="description-empty"]'].hidden = true;
    for (const name of ['previous', 'next']) node.fields[`[data-action="${name}"]`] = new Element();
  }
  return node;
}

async function loadPage(mode, fail = false, slug = '', destination = 'madinah', savedLanguage = null) {
  const status = new Element();
  const content = new Element();
  content.dataset.placeSlug = slug;
  content.dataset.destination = destination;
  const requests = [];
  const navigations = [];
  const initialUrl = new URL(`place.html?destination=${encodeURIComponent(destination)}${slug ? `&place=${encodeURIComponent(slug)}` : ''}`, 'https://example.com/ziyarat/').href;
  const historyEntries = [initialUrl];
  const historyStates = [null];
  let historyIndex = 0;
  const breadcrumb = new Element();
  const destinationBreadcrumb = new Element();
  const countryMenu = new Element();
  const countryOptions = new Element();
  const countryCurrent = new Element();
  const countrySummary = new Element();
  countryMenu.querySelector = selector => selector === 'summary' ? countrySummary : null;
  const languageMenu = new Element();
  const languageSummary = new Element();
  const languageOptions = new Element();
  const languageButtons = languageOptions.children;
  const languageContainer = new Element();
  languageMenu.querySelector = selector => selector === 'summary' ? languageSummary : null;
  const saved = {};
  const document = {
    baseURI: mode === 'home' ? 'https://example.com/ziyarat/' : initialUrl,
    title: '',
    body: {style: {setProperty() {}}},
    documentElement: {},
    querySelectorAll() { return []; },
    getElementById(id) {
      if (id === 'load-status') return status;
      if (id === 'destination-breadcrumb') return destinationBreadcrumb;
      if (id === 'country-filter' && mode === 'home') return countryMenu;
      if (id === 'country-options' && mode === 'home') return countryOptions;
      if (id === 'country-filter-current' && mode === 'home') return countryCurrent;
      if (id === 'language-container') return languageContainer;
      return id === (mode === 'home' ? 'destination-list' : 'place-content') ? content : null;
    },
    querySelector(selector) {
      return selector === '.breadcrumbs [aria-current="page"]' ? breadcrumb : null;
    },
    createDocumentFragment: () => new Element(),
    createElement: () => new Element(),
    importNode: template => {
      if (template.kind !== 'language') return fragment(template.kind);
      const node = new Element();
      node.fields['#language-menu'] = languageMenu;
      node.fields['[data-field="language-options"]'] = languageOptions;
      return node;
    }
  };
  class DOMParser {
    parseFromString() {
      return {
        getElementById: id => ({
          tagName: 'TEMPLATE',
          content: {kind: id === 'language-template' ? 'language' : id === 'destination-template' ? 'destination' : 'place'}
        })
      };
    }
  }
  const window = {
    location: {href: initialUrl, assign: url => navigations.push(url), reload: () => { saved.reloaded = true; }},
    localStorage: {getItem: key => key === 'ziyarat-language' ? savedLanguage : null, setItem: (key, value) => { saved[key] = value; }},
    history: {
      state: null,
      pushState(state, _title, url) {
        historyEntries.splice(historyIndex + 1);
        historyStates.splice(historyIndex + 1);
        historyEntries.push(new URL(url, window.location.href).href);
        historyStates.push(state);
        historyIndex += 1;
        this.state = state;
        window.location.href = historyEntries[historyIndex];
      },
      replaceState(state, _title, url) {
        this.state = state;
        window.location.href = new URL(url, window.location.href).href;
        historyEntries[historyIndex] = window.location.href;
        historyStates[historyIndex] = state;
      }
    },
    getComputedStyle: () => ({lineHeight: '20px'}),
    events: {},
    addEventListener(type, handler) { this.events[type] = handler; },
    removeEventListener(type, handler) {
      if (this.events[type] === handler) delete this.events[type];
    }
  };
  const context = vm.createContext({
    document, DOMParser, URL, window,
    console: {error() {}, warn() {}},
    fetch: async (path, options) => {
      requests.push({path, cache: options.cache});
      return {
        ok: !fail, status: 503,
        text: async () => fs.readFileSync(path, 'utf8'),
        json: async () => path === 'data/destinations.json' ? destinationIds :
          path.startsWith('locales/') || path === 'data/countries.json' || path === 'data/languages.json'
            ? JSON.parse(fs.readFileSync(path, 'utf8')) : configs[path]
      };
    }
  });
  vm.runInContext(script, context);
  await new Promise(resolve => setImmediate(resolve));
  function goToHistory(index) {
    historyIndex = index;
    window.location.href = historyEntries[index];
    window.history.state = historyStates[index];
    window.events.popstate?.({state: historyStates[index]});
  }
  return {context, status, content, requests, navigations, historyEntries, goToHistory, breadcrumb, destinationBreadcrumb, countryMenu, countryOptions, countryCurrent, countrySummary, languageMenu, languageSummary, languageButtons, saved};
}

test('homepage provides a reachable social preview without JavaScript', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const image = 'https://mtalhajamil.github.io/ziyarat/assets/images/share.jpg';
  for (const [attribute, name, content] of [
    ['property', 'og:type', 'website'],
    ['property', 'og:title', 'Places of ziyarat'],
    ['property', 'og:url', 'https://mtalhajamil.github.io/ziyarat/'],
    ['property', 'og:image', image],
    ['property', 'og:image:width', '1200'],
    ['property', 'og:image:height', '630'],
    ['name', 'twitter:card', 'summary_large_image'],
    ['name', 'twitter:image', image]
  ]) {
    assert.ok(html.includes(`<meta ${attribute}="${name}" content="${content}">`), name);
  }
  assert.ok(fs.existsSync('assets/images/share.jpg'));
});

test('renders destination data and links only available pages', async () => {
  const {status, content} = await loadPage('home');
  const cards = content.children[0].children;
  assert.equal(status.textContent, '');
  assert.deepEqual(cards.map(card => {
    const name = card.fields['[data-field="name"]'];
    return name.children[0]?.textContent || name.textContent;
  }),
    ['Makkah', 'Madinah', 'Badr', 'Taif', 'Khaybar', 'Tabuk', 'Istanbul', 'Bursa', 'Amman', 'Karak', 'Damascus', 'Aleppo', 'Cairo', 'Alexandria', 'Granada']);
  const link = cards[1].fields['[data-field="name"]'].children[0];
  assert.equal(link.href, 'place.html?destination=madinah');
  assert.equal(link.textContent, 'Madinah');
  assert.equal(cards[1].fields['[data-field="description"]'].textContent, data['data/destinations.json'][1].description);
  for (const index of [0, 1, 2]) {
    assert.equal(cards[index].fields['[data-field="status"]'].hidden, true);
    assert.equal(cards[index].fields['[data-field="description"]'].textContent, data['data/destinations.json'][index].description);
    assert.equal(cards[index].fields['[data-field="name"]'].children[0].href, data['data/destinations.json'][index].page);
  }
  for (const card of cards.slice(3)) {
    assert.equal(card.fields['[data-field="status"]'].textContent, 'Coming soon');
    assert.equal(card.fields['[data-field="name"]'].children.length, 0);
  }
  assert.deepEqual(cards.map(card => card.fields['[data-field="country"]'].textContent),
    ['Saudi Arabia', 'Saudi Arabia', 'Saudi Arabia', 'Saudi Arabia', 'Saudi Arabia', 'Saudi Arabia', 'Türkiye', 'Türkiye', 'Jordan', 'Jordan', 'Syria', 'Syria', 'Egypt', 'Egypt', 'Spain']);
});

test('city photographs use localized alt text without card credits', async () => {
  const countries = JSON.parse(fs.readFileSync('data/countries.json'));
  const cities = countries.flatMap(country => country.cities || []);
  for (const lang of ['en', 'ur', 'ar']) {
    const locale = JSON.parse(fs.readFileSync(`locales/${lang}.json`));
    const {content, status} = await loadPage('home', false, '', 'madinah', lang);
    assert.equal(status.textContent, '');
    const cards = content.children[0].children.slice(4);
    for (const [index, city] of cities.entries()) {
      const card = cards[index];
      const image = card.fields['[data-field="image"]'];
      assert.ok(fs.existsSync(city.image.src));
      assert.equal(image.src, city.image.src);
      assert.equal(image.alt, locale[city.image.altKey]);
      assert.ok(image.alt.trim());
      assert.equal(image.width, city.image.width);
      assert.equal(image.height, city.image.height);
      assert.equal(city.image.credit, undefined);
      assert.equal(card.fields['[data-field="image-credit"]'], undefined);
    }
  }
  const template = fs.readFileSync('templates.html', 'utf8').split('<template id="destination-template">')[1].split('</template>')[0];
  assert.doesNotMatch(template, /image-credit|card-credit/);
});

test('city photographs reject missing localized alt text and unsafe attribution', async () => {
  const {context} = await loadPage('home');
  context.testImage = {src: 'assets/images/city-bursa.webp', width: 800, height: 533, altKey: 'missingCityImage'};
  assert.throws(() => vm.runInContext('validateImage(testImage)', context), /locale key missingCityImage/);
  context.testImage.altKey = 'cityImageBursa';
  context.testImage.credit = {description: 'Photo', sourceUrl: 'javascript:alert(1)', license: 'CC BY', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/'};
  assert.throws(() => vm.runInContext('validateImage(testImage)', context), /Invalid image source URL/);
  context.testImage.credit.sourceUrl = 'https://example.com/photo';
  context.testContainer = new Element();
  context.testTemplates = {};
  context.testEntries = [{country: {name: 'Turkey'}, city: {name: 'Bursa', image: context.testImage}}];
  assert.throws(() => vm.runInContext('renderDestinations(testContainer, testTemplates, testEntries)', context), /must not require attribution/);
});

test('destination cards show the shared placeholder for absent and failed photos', async () => {
  const {context, content} = await loadPage('home');
  const card = content.children[0].children[0];
  const image = card.fields['[data-field="image"]'];
  const placeholder = card.fields['[data-field="image-placeholder"]'];
  assert.equal(image.hidden, false);
  assert.equal(placeholder.hidden, true);
  image.events.error();
  assert.equal(image.hidden, true);
  assert.equal(placeholder.hidden, false);
  assert.equal(card.fields['[data-field="placeholder-label"]'].textContent, 'Image unavailable');

  context.testContainer = new Element();
  context.testTemplates = {getElementById: () => ({tagName: 'TEMPLATE', content: {kind: 'destination'}})};
  context.testEntries = [{country: {name: 'Turkey'}, city: {name: 'Bursa'}}];
  vm.runInContext('renderDestinations(testContainer, testTemplates, testEntries)', context);
  const missing = context.testContainer.children[0].children[0];
  assert.equal(missing.fields['[data-field="image"]'].hidden, true);
  assert.equal(missing.fields['[data-field="image-placeholder"]'].hidden, false);
});

test('failed place photos show a localized placeholder and hide photo credit', async () => {
  const place = data['data/madinah.json'].find(item => item.image?.credit);
  const {content} = await loadPage('place', false, place.slug, 'madinah', 'ur');
  const view = content.children[0];
  const image = view.fields['[data-field="image"]'];
  assert.equal(image.src, place.image.src);
  assert.equal(view.fields['[data-field="image-credit"]'].hidden, false);
  image.events.error();
  assert.equal(image.hidden, true);
  assert.equal(view.fields['[data-field="image-placeholder"]'].hidden, false);
  assert.equal(view.fields['[data-field="image-credit"]'].hidden, true);
  assert.equal(view.fields['[data-field="placeholder-label"]'].textContent, 'تصویر دستیاب نہیں');
});

test('country selection shows requested cities as coming soon without links', async () => {
  const {countryMenu, countryOptions, countryCurrent, countrySummary, content} = await loadPage('home');
  const expected = {
    turkiye: ['Istanbul', 'Bursa'],
    jordan: ['Amman', 'Karak'],
    syria: ['Damascus', 'Aleppo'],
    egypt: ['Cairo', 'Alexandria'],
    spain: ['Granada']
  };
  assert.deepEqual(countryOptions.children.map(option => option.dataset.country),
    ['all', 'saudi-arabia', ...Object.keys(expected)]);
  assert.equal(countryCurrent.textContent, 'All countries');
  assert.equal(countryOptions.children[0].getAttribute('aria-pressed'), 'true');
  for (const [country, cities] of Object.entries(expected)) {
    const option = countryOptions.children.find(button => button.dataset.country === country);
    countryMenu.open = true;
    option.events.click();
    assert.equal(option.getAttribute('aria-pressed'), 'true');
    assert.equal(countryMenu.open, false);
    assert.equal(countrySummary.focused, true);
    const cards = content.children[0].children;
    assert.deepEqual(cards.map(card => card.fields['[data-field="name"]'].textContent), cities);
    for (const card of cards) {
      assert.equal(card.fields['[data-field="status"]'].textContent, 'Coming soon');
      assert.equal(card.fields['[data-field="name"]'].children.length, 0);
    }
    countryOptions.children[0].events.click();
    assert.equal(content.children[0].children.length, 15);
    countryMenu.open = true;
    countrySummary.focused = false;
    countryMenu.events.keydown({key: 'Escape'});
    assert.equal(countryMenu.open, false);
    assert.equal(countrySummary.focused, true);
  }
  countryOptions.children.find(button => button.dataset.country === 'saudi-arabia').events.click();
  const saudiCards = content.children[0].children;
  assert.deepEqual(saudiCards.map(card => {
    const name = card.fields['[data-field="name"]'];
    return name.children[0]?.textContent || name.textContent;
  }), ['Makkah', 'Madinah', 'Badr', 'Taif', 'Khaybar', 'Tabuk']);
  for (const card of saudiCards.slice(4)) {
    assert.equal(card.fields['[data-field="status"]'].textContent, 'Coming soon');
    assert.equal(card.fields['[data-field="name"]'].children.length, 0);
  }
});

test('language choices come from validated configuration', async () => {
  const {context, languageButtons} = await loadPage('home', false, '', 'madinah', 'unknown');
  const config = JSON.parse(fs.readFileSync('data/languages.json'));
  assert.deepEqual(languageButtons.map(button => button.dataset.language), config.languages.map(item => item.id));
  assert.equal(context.document.documentElement.lang, config.defaultLanguage);
  context.badConfig = {...config, languages: [{...config.languages[0], locale: '../outside.json'}]};
  context.fetch = async () => ({ok: true, json: async () => context.badConfig});
  await assert.rejects(() => context.setupLocale({}), /Invalid language configuration/);
});

test('city heading and menus inherit text direction for mirrored RTL layout', () => {
  const css = fs.readFileSync('styles.css', 'utf8');
  assert.match(css, /\.city-list-heading\s*\{[^}]*display:\s*flex;[^}]*justify-content:\s*space-between/s);
  assert.doesNotMatch(css, /\.city-list-heading\s*\{[^}]*direction:\s*ltr/s);
  assert.match(css, /\.language-options,\s*\.filter-options\s*\{[^}]*inset-inline-end:\s*0/s);
  assert.match(css, /\[dir="rtl"\] \.nearby-map \.leaflet-left\s*\{[^}]*right:/s);
  assert.match(css, /\.trip-stops label\s*\{[^}]*display:\s*flex;/s);
  assert.doesNotMatch(css, /\.trip-stops label\s*\{[^}]*direction:\s*ltr/s);
});

test('Arabic preference selects RTL, Arabic names and the Arabic description', async () => {
  const place = await loadPage('place', false, 'quba', 'madinah', 'ar');
  assert.equal(place.context.document.documentElement.lang, 'ar');
  assert.equal(place.context.document.documentElement.dir, 'rtl');
  assert.equal(place.languageButtons[2].getAttribute('aria-pressed'), 'true');
  const quba = JSON.parse(fs.readFileSync('data/madinah.json')).places.find(item => item.slug === 'quba');
  assert.ok(quba.arabicName && quba.arabic);
  assert.equal(place.content.children[0].fields['[data-field="name"]'].textContent, quba.arabicName);
  assert.equal(place.content.children[0].fields['[data-field="arabic-panel"]'].hidden, false);
  assert.equal(place.content.children[0].fields['[data-field="urdu-panel"]'].hidden, true);
  const home = await loadPage('home', false, '', 'madinah', 'ar');
  // Destinations have no supplied Arabic names, so they fall back to the English name rather than inventing one.
  assert.equal(home.content.children[0].children[1].fields['[data-field="name"]'].children[0].textContent, 'Madinah');
});

test('Urdu interpolated values are isolated for bidirectional text', async () => {
  const {context} = await loadPage('home', false, '', 'madinah', 'ur');
  context.testValues = {name: 'Quba', distance: '1.2'};
  const message = vm.runInContext("t('distance', testValues)", context);
  assert.match(message, /\u2068Quba\u2069/);
  assert.match(message, /\u20681\.2\u2069/);
});

test('Urdu preference persists across pages, uses RTL, and selects Urdu descriptions', async () => {
  const home = await loadPage('home', false, '', 'madinah', 'ur');
  assert.equal(home.context.document.documentElement.lang, 'ur');
  assert.equal(home.context.document.documentElement.dir, 'rtl');
  assert.equal(home.languageButtons[1].getAttribute('aria-pressed'), 'true');
  assert.deepEqual(home.languageButtons.map(button => button.textContent), ['English', 'اردو', 'العربية']);
  assert.equal(home.content.children[0].children[1].fields['[data-field="name"]'].children[0].textContent, 'مدینہ منورہ');
  home.countryOptions.children.find(button => button.dataset.country === 'turkiye').events.click();
  assert.deepEqual(home.content.children[0].children.map(card => card.fields['[data-field="name"]'].textContent), ['استنبول', 'برصہ']);
  assert.equal(home.content.children[0].children[0].fields['[data-field="status"]'].textContent, 'جلد دستیاب');
  home.languageMenu.open = true;
  home.languageMenu.events.keydown({key: 'Escape'});
  assert.equal(home.languageMenu.open, false);
  assert.equal(home.languageSummary.focused, true);
  home.languageButtons[0].events.click();
  assert.equal(home.saved['ziyarat-language'], 'en');
  assert.equal(home.saved.reloaded, true);

  const place = await loadPage('place', false, 'quba', 'madinah', 'ur');
  assert.equal(place.destinationBreadcrumb.textContent, 'مدینہ منورہ');
  assert.equal(place.content.children[0].fields['[data-field="name"]'].textContent, 'مسجد قبا');
  assert.equal(place.content.children[0].fields['[data-field="urdu-panel"]'].hidden, false);
  assert.equal(place.languageButtons[1].getAttribute('aria-pressed'), 'true');
  place.languageButtons[0].events.click();
  assert.equal(place.saved['ziyarat-language'], 'en');
  assert.equal(place.saved.reloaded, true);
});

test('locale files contain matching nonempty interface keys', () => {
  const en = JSON.parse(fs.readFileSync('locales/en.json'));
  const ur = JSON.parse(fs.readFileSync('locales/ur.json'));
  assert.deepEqual(Object.keys(ur).sort(), Object.keys(en).sort());
  for (const key of Object.keys(en)) {
    assert.ok(en[key].trim() && ur[key].trim(), key);
    assert.deepEqual([...en[key].matchAll(/\{\w+\}/g)].map(match => match[0]).sort(),
      [...ur[key].matchAll(/\{\w+\}/g)].map(match => match[0]).sort(), key);
  }
  for (const path of ['index.html', 'place.html', 'nearby/index.html', 'templates.html']) {
    const markup = fs.readFileSync(path, 'utf8');
    for (const match of markup.matchAll(/data-i18n(?:-aria-label|-title)?="([^"]+)"/g)) {
      assert.ok(en[match[1]] && ur[match[1]], `${path}: ${match[1]}`);
    }
  }
});

test('available destination link covers the card and has a visible keyboard focus', () => {
  const css = fs.readFileSync('styles.css', 'utf8');
  const template = fs.readFileSync('templates.html', 'utf8');
  assert.doesNotMatch(template, /class="card-label"/);
  assert.match(css, /\.destination-card\s*\{[^}]*position:\s*relative/s);
  assert.match(css, /\.destination-link::after\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0/s);
  assert.match(css, /\.destination-card:focus-within\s*\{[^}]*outline:\s*2px solid/s);
});

test('renders each supplied place and navigates using shared page URLs', async () => {
  const places = data['data/madinah.json'];
  assert.deepEqual(places.map(place => place.name), [
    'Masjid Quba', 'Masjid Jummah', 'Masjid Qiblatain', 'Masjid Ghamama',
    'Masjid al-Saqia', 'Masjid Umar (R.A)', "Ka'b bin Ashraf's Qila",
    'Masjid-e-Shaykhain', 'Jabal-e-Uhud', 'Jabal-e-Ruma', 'Masjid Fasih',
    'Masjid-e-Rayah', "Masjid-e-Sab'ah", 'Masjid-e-Fath',
    'Masjid-e-Utban bin Malik (R.A)', 'Masjid Banu Unaif',
    'Masjid Al-Mustarāh (Masjid Bani Harisa)', 'Masjid Abuzar Ghifari (Masjid Sajdah)',
    'Masjid-e-Ijaba (Mubaahila)', 'Masjid banu zafar', 'Masjid al-Sabq',
    'Saqifah Bani Saedah', 'Masjid-e-tooba', 'Masjid MinarTeen', 'Ares Well',
    "Uthman Ibn Affan's Farm & Well", 'Ghars well', 'Khaake Shifa'
  ]);
  for (const [index, place] of places.entries()) {
    const {status, content, navigations, historyEntries} = await loadPage('place', false, place.slug);
    const view = content.children[0];
    assert.equal(status.textContent, '');
    assert.equal(view.fields['[data-field="name"]'].textContent, place.name);
    if (place.english !== undefined || place.urdu !== undefined) {
      assert.equal(view.fields['[data-field="english"]'].textContent, place.english ?? 'English translation coming soon.');
      assert.equal(view.fields['[data-field="urdu"]'].textContent, place.urdu ?? 'Urdu description coming soon.');
      assert.equal(view.fields['[data-field="description-empty"]'].hidden, true);
      assert.equal(view.fields['[data-field="descriptions"]'].hidden, false);
    } else {
      assert.equal(view.fields['[data-field="descriptions"]'].hidden, true);
      assert.equal(view.fields['[data-field="description-empty"]'].hidden, false);
    }
    assert.equal(view.fields['[data-field="video"]'].hidden, !place.videoUrl);
    if (place.videoUrl) assert.equal(view.fields['[data-field="video"]'].href, place.videoUrl);
    assert.equal(view.fields['[data-field="map"]'].href, place.mapUrl);
    assert.equal(view.fields['[data-field="map"]'].hidden, !place.mapUrl);
    assert.equal(view.fields['[data-field="map-unavailable"]'].hidden, Boolean(place.mapUrl));
    if (place.image) {
      assert.equal(view.fields['[data-field="image"]'].src, place.image.src);
      assert.ok(fs.existsSync(place.image.src));
      assert.equal(view.fields['[data-field="image-placeholder"]'].hidden, true);
    } else {
      assert.equal(view.fields['[data-field="image"]'].hidden, true);
      assert.equal(view.fields['[data-field="image-placeholder"]'].hidden, false);
    }
    if (place.image?.credit) {
      assert.equal(view.fields['[data-field="image-credit"]'].hidden, false);
      assert.equal(view.fields['[data-field="image-source"]'].href, place.image.credit.sourceUrl);
      assert.equal(view.fields['[data-field="image-license"]'].href, place.image.credit.licenseUrl);
    } else {
      assert.equal(view.fields['[data-field="image-credit"]'].hidden, true);
    }
    assert.equal(view.fields['[data-action="next"]'].disabled, false);
    view.fields['[data-action="next"]'].events.click();
    const nextPlace = places[(index + 1) % places.length];
    assert.equal(content.children[0].fields['[data-field="name"]'].textContent, nextPlace.name);
    assert.equal(historyEntries[1], `https://example.com/ziyarat/place.html?destination=madinah&place=${nextPlace.slug}`);
    content.children[0].fields['[data-action="previous"]'].events.click();
    assert.equal(content.children[0].fields['[data-field="name"]'].textContent, place.name);
    assert.equal(navigations.length, 0);
  }
});

test('Madinah place photos use their location codes and exist locally', () => {
  for (const place of data['data/madinah.json'].filter(place => place.image)) {
    assert.equal(place.image.src, `assets/images/${place.sourceCode}.jpg`);
    assert.ok(fs.existsSync(place.image.src));
  }
});

test('previous and next update place content in-page and honor browser history', async () => {
  const {context, content, historyEntries, goToHistory, navigations, breadcrumb} =
    await loadPage('place', false, 'quba');
  const places = data['data/madinah.json'];
  const initialUrl = historyEntries[0];
  content.children[0].fields['[data-action="next"]'].events.click();

  assert.equal(content.children[0].fields['[data-field="name"]'].textContent, places[1].name);
  assert.equal(historyEntries.length, 2);
  assert.equal(historyEntries[1], `https://example.com/ziyarat/place.html?destination=madinah&place=${places[1].slug}`);
  assert.equal(navigations.length, 0);
  assert.equal(context.document.title, `${places[1].name} | Ziyarat`);
  assert.equal(breadcrumb.textContent, places[1].name);
  assert.equal(content.children[0].classList.contains('place-changing'), true);
  assert.equal(content.children[0].fields['[data-field="name"]'].focused, true);
  const template = fs.readFileSync('templates.html', 'utf8');
  const css = fs.readFileSync('styles.css', 'utf8');
  assert.match(template, /aria-live="polite" tabindex="-1"/);
  assert.match(css, /\.place-preview\.place-changing\s*\{\s*animation:\s*place-change/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.place-preview\.place-changing\s*\{\s*animation:\s*none;/);

  goToHistory(0);
  assert.equal(context.document.title, `${places[0].name} | Ziyarat`);
  assert.equal(content.children[0].fields['[data-field="name"]'].textContent, places[0].name);
  assert.equal(context.window.location.href, initialUrl);

  goToHistory(1);
  assert.equal(context.document.title, `${places[1].name} | Ziyarat`);
  assert.equal(content.children[0].fields['[data-field="name"]'].textContent, places[1].name);
});

test('shared page defaults to the first place and rejects invalid destinations', async () => {
  const {status, content, destinationBreadcrumb} = await loadPage('place');
  assert.equal(status.textContent, '');
  assert.equal(content.children[0].fields['[data-field="name"]'].textContent, 'Masjid Quba');
  assert.equal(destinationBreadcrumb.textContent, 'Madinah');
  assert.equal(destinationBreadcrumb.href, 'place.html?destination=madinah');
  for (const destination of ['', '../madinah', 'Madinah']) {
    const invalid = await loadPage('place', false, '', destination);
    assert.match(invalid.status.textContent, /Unable to load content/);
    assert.equal(invalid.requests.some(request => request.path === `data/${destination}.json`), false);
  }
});

test('includes every named Madinah source site and supplied video URL without blank rows', () => {
  const places = data['data/madinah.json'];
  assert.equal(places.length, 28);
  assert.deepEqual(places.slice(17).map(place => place.name), [
    'Masjid Abuzar Ghifari (Masjid Sajdah)', 'Masjid-e-Ijaba (Mubaahila)',
    'Masjid banu zafar', 'Masjid al-Sabq', 'Saqifah Bani Saedah', 'Masjid-e-tooba',
    'Masjid MinarTeen', 'Ares Well', "Uthman Ibn Affan's Farm & Well", 'Ghars well', 'Khaake Shifa'
  ]);
  assert.deepEqual(places.slice(0, 17).map(place => place.sourceCode), [
    'MED-QUBA', 'MED-JUMMA', 'MED-QIBLAT', 'MED-GHAMAMA', 'MED-SAQIA', 'MED-UMAR',
    'MED-KAB-ASHRAF', 'MED-SHAYKHAIN', 'MED-UHUD', 'MED-RUMA', 'MED-FASIH',
    'MED-RAYA', 'MED-SABA', 'MED-FATAH', 'MED-UTBAN', 'MED-BANU-UNAIF', 'MED-MUSTARAH'
  ]);
  assert.deepEqual(places.filter(place => place.videoUrl).map(place => [place.slug, place.videoUrl]), [
    ['saqia', 'https://www.youtube.com/shorts/FVdwdYbFbqw'],
    ['utban', 'https://www.youtube.com/shorts/GNv5tLUf9yo'],
    ['banu-unaif', 'https://www.youtube.com/shorts/u4c0VYG7mFI']
  ]);
  for (const place of places) {
    assert.equal(Boolean(place.mapUrl), place.sourceCode !== 'MED-TOOBA');
  }
});

test('displays image attribution and rejects unsafe credit links', async () => {
  const {context} = await loadPage('place');
  const credit = {
    description: 'Example image by Photographer (resized)',
    sourceUrl: 'https://commons.wikimedia.org/example',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/'
  };
  context.container = new Element(); context.container.dataset.destination = "madinah";
  context.places = [{...data['data/madinah.json'][0], image: {...data['data/madinah.json'][0].image, credit}}];
  vm.runInContext("renderPlaces(container, {content: {kind: 'place'}}, places)", context);
  const view = context.container.children[0];
  assert.equal(view.fields['[data-field="image-credit"]'].hidden, false);
  assert.equal(view.fields['[data-field="image-source"]'].textContent, credit.description);
  assert.equal(view.fields['[data-field="image-source"]'].href, credit.sourceUrl);
  assert.equal(view.fields['[data-field="image-license"]'].textContent, credit.license);
  assert.equal(view.fields['[data-field="image-license"]'].href, credit.licenseUrl);
  context.places[0].image.credit.licenseUrl = 'javascript:alert(1)';
  assert.throws(
    () => vm.runInContext("renderPlaces(container, {content: {kind: 'place'}}, places)", context),
    /Invalid image license URL/
  );
});

test('Makkah and Badr load their own data, placeholders and local navigation', async () => {
  const makkah = data['data/makkah.json'];
  assert.deepEqual(makkah.map(place => place.sourceCode), [
    'MAK-HUDAYBIYYAH', 'MAK-THAWR', 'MAK-HIJRAH', 'MAK-ABU-BAKR', 'MAK-IBN-ZUBAIR',
    'MAK-ASMA-ABI-BAKR', 'MAK-IBN-UMAR', 'MAK-BAYAH', 'MAK-KHUBAYB', 'MAK-MAIMOONA',
    'MAK-WADI-HALEEMA', 'MAK-ABU-QUBAIS', 'MAK-MOUNT-ABU-QUBAIS', 'MAK-HIRA',
    'MAK-SHUBAIKA', 'MAK-MUALLAA', 'MAK-JINN'
  ]);
  assert.deepEqual(makkah.map(place => place.name), [
    'Masjid Al-Hudaybiyyah (Al-Shumaisi)', 'Ghar Thawr (Cave of Thawr / جبل ثور)',
    'Masjid Al-Hijrah', 'Masjid Abu Bakr As-Siddiq (Makkah)', 'Maqam e Abdullah Ibn Zubair RA',
    'Maqam e Asma Binte Abi Bakr RA', 'Grave of Abdullah Ibn Umar RA',
    "Masjid Al-Bay'ah (مسجد البيعة / عقبة)", 'Masjid Khubayb Bin Adiy RA (Tan\'im)',
    'Grave of Hazrat Maimoona RA (Saraf)', 'Wadi e Haleema', 'Abu Qubais', 'Mount Abu Qubais',
    'Gar e Hira (Cave of Hira)', 'Al-Shubaika Cementry', 'Al Muallaa Cemetery', 'Masjid Jinn'
  ]);
  assert.deepEqual(makkah.slice(0, 10).map(place => new URL(place.mapUrl).searchParams.get('query')), [
    'Masjid Al-Hudaybiyyah (Al-Shumaisi), Makkah', 'Ghar Thawr (Cave of Thawr / جبل ثور), Makkah',
    'Masjid Al-Hijrah, Makkah', 'Masjid Abu Bakr As-Siddiq (Makkah), Makkah',
    'Maqam e Abdullah Ibn Zubair RA, Makkah', 'Maqam e Asma Binte Abi Bakr RA, Makkah',
    'Grave of Abdullah Ibn Umar RA, Makkah', "Masjid Al-Bay'ah (مسجد البيعة / عقبة), Makkah",
    "Masjid Khubayb Bin Adiy RA (Tan'im), Makkah", 'Grave of Hazrat Maimoona RA (Saraf), Makkah'
  ]);
  for (const [destination, count] of [['makkah', 17], ['badr', 6]]) {
    const places = data[`data/${destination}.json`];
    assert.equal(places.length, count);
    for (const place of places) {
      const {status, content, requests, navigations, historyEntries} =
        await loadPage('place', false, place.slug, destination);
      assert.equal(status.textContent, '');
      assert.ok(requests.some(request => request.path === `data/${destination}.json`));
      const view = content.children[0];
      assert.equal(view.fields['[data-field="name"]'].textContent, place.name);
      assert.equal(view.fields['[data-field="map"]'].href, place.mapUrl);
      if (new URL(place.mapUrl).hostname === 'www.google.com') {
        assert.equal(new URL(place.mapUrl).searchParams.get('query'), `${place.name}, ${destination === 'makkah' ? 'Makkah' : 'Badr'}`);
      }
      assert.equal(view.fields['[data-field="image-placeholder"]'].hidden, Boolean(place.image));
      if (place.image) {
        assert.equal(place.image.src, `assets/images/${place.sourceCode}.jpg`);
        assert.ok(fs.existsSync(place.image.src));
        assert.equal(view.fields['[data-field="image"]'].src, place.image.src);
        assert.equal(view.fields['[data-field="image-credit"]'].hidden, !place.image.credit);
        if (place.image.credit) {
          assert.equal(view.fields['[data-field="image-source"]'].textContent, place.image.credit.description);
          assert.equal(view.fields['[data-field="image-license"]'].href, place.image.credit.licenseUrl);
        }
      }
      assert.equal(view.fields['[data-field="description-empty"]'].hidden, Boolean(place.english || place.urdu));
      view.fields['[data-action="next"]'].events.click();
      const nextPlace = places[(places.indexOf(place) + 1) % count];
      assert.equal(content.children[0].fields['[data-field="name"]'].textContent, nextPlace.name);
      assert.equal(
        historyEntries[1],
        `https://example.com/ziyarat/place.html?destination=${destination}&place=${nextPlace.slug}`
      );
      content.children[0].fields['[data-action="previous"]'].events.click();
      assert.equal(content.children[0].fields['[data-field="name"]'].textContent, place.name);
      assert.equal(navigations.length, 0);
    }
    const {content} = await loadPage('place', false, '', destination);
    assert.equal(content.children[0].fields['[data-field="name"]'].textContent, places[0].name);
  }
  const {status} = await loadPage('place', false, '', '../unknown');
  assert.match(status.textContent, /Unable to load content/);
});

test('descriptions follow the global language without changing text', async () => {
  for (const [destination, place] of ['madinah', 'makkah'].flatMap(id =>
    data[`data/${id}.json`].filter(place => place.english !== undefined).map(place => [id, place]))) {
    for (const language of ['en', 'ur', 'ar']) {
      const {content} = await loadPage('place', false, place.slug, destination, language);
      const view = content.children[0];
      assert.equal(view.fields['[data-field="english-panel"]'].hidden, language !== 'en');
      assert.equal(view.fields['[data-field="urdu-panel"]'].hidden, language !== 'ur');
      assert.equal(view.fields['[data-field="arabic-panel"]'].hidden, language !== 'ar');
      assert.equal(view.fields['[data-field="english"]'].textContent, place.english);
      assert.equal(view.fields['[data-field="urdu"]'].textContent, place.urdu);
      assert.equal(view.fields['[data-field="arabic"]'].textContent,
        place.arabic ?? JSON.parse(fs.readFileSync('locales/ar.json')).arabicSoon);
    }
  }
  const template = fs.readFileSync('templates.html', 'utf8');
  assert.match(template, /data-field="urdu-panel" lang="ur" dir="rtl"/);
  assert.match(template, /data-field="arabic-panel" lang="ar" dir="rtl"/);
  assert.doesNotMatch(template, /language-toggle|data-field="language-(?:en|ur)"/);
  assert.doesNotMatch(template, /id="(?:english|urdu)-heading"/);
  assert.match(template, /aria-label="English description"/);
  assert.match(template, /aria-label="Urdu description"/);
  for (const page of ['index.html', 'place.html', 'nearby/index.html']) {
    assert.match(fs.readFileSync(page, 'utf8'), /id="language-container"/);
  }
  assert.match(template, /id="language-template"/);
  assert.match(template, /id="language-menu"/);
});

test('sheet-imported descriptions render in their selected language', async () => {
  const header = 'Code,Name,Location,Latitude,Longitude,Video Link,Description Urdu,Description English\n';
  const row = (code, urdu = '', english = '') =>
    [code, '', '', '', '', '', urdu, english].map(value => `"${value.replaceAll('"', '""')}"`).join(',') + '\n';
  const place = {...data['data/madinah.json'][0]};
  delete place.urdu;
  delete place.english;
  const documents = {
    madinah: {id: 'madinah', places: [place]},
    makkah: {id: 'makkah', places: [{sourceCode: 'MAK-A'}]},
    badr: {id: 'badr', places: [{sourceCode: 'BDR-A'}]}
  };
  const imported = planSync({
    madinah: header + row(place.sourceCode, 'اردو تفصیل', 'English description'),
    makkah: header + row('MAK-A'),
    badr: header + row('BDR-A')
  }, documents).documents.madinah.places;
  for (const language of ['en', 'ur']) {
    const {context} = await loadPage('place', false, '', 'madinah', language);
    context.container = new Element();
    context.container.dataset.destination = 'madinah';
    context.places = imported;
    vm.runInContext("renderPlaces(container, {content: {kind: 'place'}}, places)", context);
    const view = context.container.children[0];
    assert.equal(view.fields['[data-field="english"]'].textContent, 'English description');
    assert.equal(view.fields['[data-field="urdu"]'].textContent, 'اردو تفصیل');
    assert.equal(view.fields['[data-field="english-panel"]'].hidden, language !== 'en');
    assert.equal(view.fields['[data-field="urdu-panel"]'].hidden, language !== 'ur');
  }
});

test('description previews expand after three lines and omit redundant controls', async () => {
  const {context} = await loadPage('place');
  context.container = new Element(); context.container.dataset.destination = "madinah";
  context.container.dataset = {placeSlug: 'quba', destination: 'madinah'};
  context.places = [{...data['data/madinah.json'][0], english: 'Long description. '.repeat(30), urdu: 'طویل تفصیل۔ '.repeat(30)}];
  vm.runInContext("renderPlaces(container, {content: {kind: 'place'}}, places)", context);
  const view = context.container.children[0];
  const english = view.fields['[data-field="english"]'];
  const more = view.fields['[data-field="english-more"]'];
  assert.equal(english.dataset.collapsed, 'true');
  assert.equal(more.hidden, false);
  assert.equal(more.textContent, 'Show more');
  assert.equal(more.getAttribute('aria-expanded'), 'false');
  assert.equal(more.getAttribute('aria-label'), 'Show more description');
  more.events.click();
  assert.equal(english.dataset.collapsed, 'false');
  assert.equal(more.textContent, 'Show less');
  assert.equal(more.getAttribute('aria-expanded'), 'true');
  assert.equal(more.getAttribute('aria-label'), 'Show less description');
  more.events.click();
  assert.equal(english.dataset.collapsed, 'true');
  assert.equal(more.getAttribute('aria-expanded'), 'false');
  vm.runInContext("language = 'ur'; renderPlaces(container, {content: {kind: 'place'}}, places)", context);
  const urduView = context.container.children[0];
  const urduMore = urduView.fields['[data-field="urdu-more"]'];
  assert.equal(urduMore.hidden, false);
  assert.equal(urduView.fields['[data-field="urdu"]'].dataset.collapsed, 'true');
  assert.equal(urduMore.getAttribute('aria-label'), 'مزید تفصیل دکھائیں');
  urduMore.events.click();
  assert.equal(urduMore.getAttribute('aria-label'), 'کم تفصیل دکھائیں');

  vm.runInContext("language = 'en'", context);
  context.container = new Element(); context.container.dataset.destination = "madinah";
  context.container.dataset = {placeSlug: 'quba', destination: 'madinah'};
  context.places = [{...data['data/madinah.json'][0], english: 'Brief.', urdu: 'مختصر۔'}];
  vm.runInContext("renderPlaces(container, {content: {kind: 'place'}}, places)", context);
  const short = context.container.children[0].fields['[data-field="english-more"]'];
  assert.equal(short.hidden, true);
  context.container.children[0].fields['[data-field="english"]']._scrollHeight = 100;
  context.window.events.resize();
  assert.equal(short.hidden, false);
  assert.equal(context.container.children[0].fields['[data-field="english"]'].dataset.collapsed, 'true');
});

test('all supplied Urdu descriptions have English translations', () => {
  for (const destination of ['madinah', 'makkah', 'badr']) {
    for (const place of data[`data/${destination}.json`]) {
      if (place.urdu) assert.ok(place.english?.trim(), `${destination}/${place.slug}`);
    }
  }
});

test('supports Urdu-only descriptions without inventing an English translation', async () => {
  const {context} = await loadPage('place');
  context.container = new Element(); context.container.dataset.destination = "madinah";
  context.container.dataset = {placeSlug: 'saqia', destination: 'madinah'};
  const urdu = 'اصل اردو متن۔';
  context.places = [{...data['data/madinah.json'][4], english: undefined, urdu}];
  vm.runInContext("renderPlaces(container, {content: {kind: 'place'}}, places)", context);
  const view = context.container.children[0];
  assert.equal(view.fields['[data-field="english"]'].textContent, 'English translation coming soon.');
  assert.equal(view.fields['[data-field="urdu"]'].textContent, urdu);
  assert.equal(view.fields['[data-field="english-panel"]'].hidden, false);
  assert.equal(view.fields['[data-field="urdu-panel"]'].hidden, true);
});

test('places map and video actions in a responsive shared row', () => {
  const template = fs.readFileSync('templates.html', 'utf8');
  const css = fs.readFileSync('styles.css', 'utf8');
  assert.match(template, /<div class="place-actions">\s*<a class="map-link"[\s\S]*?<\/a>\s*<span class="map-unavailable"[\s\S]*?<\/span>\s*<a class="video-link"[\s\S]*?<\/a>\s*<\/div>/);
  assert.match(css, /\.place-actions\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap/s);
  assert.match(css, /\.map-link\s*\{[^}]*flex:\s*[^;]+;/s);
  assert.match(css, /\.video-link\s*\{[^}]*flex:\s*[^;]+;/s);
  assert.match(css, /\.video-link\[hidden\]\s*\{\s*display:\s*none;/);
});

test('place controls use accessible icons instead of text arrows', () => {
  const template = fs.readFileSync('templates.html', 'utf8');
  const css = fs.readFileSync('styles.css', 'utf8');
  assert.match(template, /class="map-link"[^>]*>[\s\S]*?<svg aria-hidden="true" focusable="false"[^>]*>[\s\S]*?<circle/);
  for (const action of ['previous', 'next']) {
    assert.match(template, new RegExp(`data-action="${action}"[^>]*><svg aria-hidden="true" focusable="false"`));
  }
  assert.doesNotMatch(template, /&(?:l|r)arr;/);
  assert.match(css, /\[dir="rtl"\] \.slider-arrow\s*\{[^}]*scaleX\(-1\)/s);
  assert.doesNotMatch(css, /\[dir="rtl"\] \.map-link[^{]*\{/);
});

test('destination themes provide distinct validated controls', async () => {
  const css = fs.readFileSync('styles.css', 'utf8');
  const themes = ['madinah', 'makkah', 'badr'].map(id => configs[`data/${id}.json`].theme);
  assert.equal(new Set(themes.map(theme => theme.control)).size, 3);
  const {context} = await loadPage('place');
  for (const theme of themes) assert.doesNotThrow(() => context.applyDestinationTheme(theme));
  assert.throws(() => context.applyDestinationTheme({...themes[0], control: 'red; background: url(https://example.com)'}), /Invalid theme color/);
  assert.match(css, /\.map-link\s*\{[^}]*background:\s*var\(--place-control\)/s);
  assert.match(css, /\.video-link\s*\{[^}]*background:\s*var\(--place-video\)/s);
});

test('renders only validated optional YouTube video links', async () => {
  const {context} = await loadPage('place');
  context.container = new Element(); context.container.dataset.destination = "madinah";
  context.container.dataset = {placeSlug: 'saqia', destination: 'madinah'};
  context.places = [{
    ...data['data/madinah.json'][4],
    videoUrl: 'https://www.youtube.com/shorts/FVdwdYbFbqw'
  }];
  vm.runInContext("renderPlaces(container, {content: {kind: 'place'}}, places)", context);
  const video = context.container.children[0].fields['[data-field="video"]'];
  assert.equal(video.hidden, false);
  assert.equal(video.href, context.places[0].videoUrl);
  assert.equal(video.target, '_blank');
  context.places[0].videoUrl = 'https://example.com/video';
  assert.throws(
    () => vm.runInContext("renderPlaces(container, {content: {kind: 'place'}}, places)", context),
    /YouTube HTTPS link/
  );
});

test('shows the licensed Banu Unaif photo with its attribution', async () => {
  const {content} = await loadPage('place', false, 'banu-unaif');
  const view = content.children[0];
  assert.equal(view.fields['[data-field="image"]'].src, 'assets/images/MED-BANU-UNAIF.jpg');
  assert.equal(view.fields['[data-field="image-credit"]'].hidden, false);
  assert.match(view.fields['[data-field="image-source"]'].textContent, /Ayman dhū alghiná/);
});

test('disables navigation for a single place', async () => {
  const {context} = await loadPage('place');
  context.places = [data['data/madinah.json'][0]];
  context.container = new Element(); context.container.dataset.destination = "madinah";
  vm.runInContext("renderPlaces(container, {content: {kind: 'place'}}, places)", context);
  const view = context.container.children[0];
  assert.equal(view.fields['[data-action="previous"]'].disabled, true);
  assert.equal(view.fields['[data-action="next"]'].disabled, true);
});

test('rejects unknown, unsafe or duplicate place slugs', async () => {
  const {status} = await loadPage('place', false, 'missing');
  assert.match(status.textContent, /Unable to load content/);
  const {context} = await loadPage('place');
  context.container = new Element(); context.container.dataset.destination = "madinah";
  for (const places of [
    [{...data['data/madinah.json'][0], slug: '../quba'}],
    [data['data/madinah.json'][0], data['data/madinah.json'][0]]
  ]) {
    context.places = places;
    assert.throws(
      () => vm.runInContext("renderPlaces(container, {content: {kind: 'place'}}, places)", context),
      /Invalid or duplicate place slug/
    );
  }
});

test('shows an error when content cannot be loaded', async () => {
  const {status, content} = await loadPage('home', true);
  assert.match(status.textContent, /Unable to load content/);
  assert.equal(content.children.length, 0);
});

test('rejects unsafe map URLs before rendering', async () => {
  const {context} = await loadPage('place');
  context.places = [{...data['data/madinah.json'][0], mapUrl: 'javascript:alert(1)'}];
  context.container = new Element(); context.container.dataset.destination = "madinah";
  assert.throws(
    () => vm.runInContext("renderPlaces(container, {content: {kind: 'place'}}, places)", context),
    /Google Maps HTTPS link/
  );
  assert.equal(context.container.children.length, 0);
});

test('revalidates templates and data instead of using stale cached content', async () => {
  const {requests} = await loadPage('place');
  assert.deepEqual(requests.map(request => request.path), ['templates.html', 'data/languages.json', 'locales/en.json', 'data/madinah.json']);
  assert.ok(requests.every(request => request.cache === 'no-cache'));
});

test('all pages use the same versioned stylesheet and script', () => {
  const pages = ['index.html', 'place.html', 'nearby/index.html']
    .map(path => fs.readFileSync(path, 'utf8'));
  for (const asset of ['styles.css', 'site.js']) {
    const versioned = pages.map(page => page.match(new RegExp(`${asset.replace('.', '\\.')}\\?v=[\\w-]+`))?.[0]);
    assert.ok(versioned[0]);
    assert.ok(versioned.every(version => version === versioned[0]));
  }
  for (const asset of ['ziyaraat-favicon.png', 'ziyaraat-apple.png']) {
    const references = pages.map(page => page.match(new RegExp(`assets/images/${asset.replace('.', '\\.')}\\?v=[\\w-]+`))?.[0]);
    assert.ok(references[0]);
    assert.ok(references.every(reference => reference === references[0]));
    assert.ok(fs.existsSync(`assets/images/${asset}`));
  }
  for (const page of pages) assert.match(page, /<a class="brand"[^>]*><img src="assets\/images\/ziyaraat-logo\.webp"[^>]*alt="">/);
  assert.ok(fs.existsSync('assets/images/ziyaraat-logo.webp'));
});

test('shared page and nearby page resolve resources under a project path', () => {
  const nearby = fs.readFileSync('nearby/index.html', 'utf8');
  assert.ok(nearby.includes('<base href="../">'));
  for (const root of [new URL('https://example.com/ziyarat/place.html?destination=madinah'),
    new URL('../', 'https://example.com/ziyarat/nearby/')]) {
    for (const asset of ['styles.css', 'site.js', 'templates.html', 'data/madinah.json', 'assets/images/MED-QUBA.jpg', 'assets/images/ziyaraat-logo.webp', 'assets/images/ziyaraat-favicon.png']) {
      assert.equal(new URL(asset, root).href, `https://example.com/ziyarat/${asset}`);
    }
    assert.equal(new URL('place.html?destination=madinah&place=quba', root).href,
      'https://example.com/ziyarat/place.html?destination=madinah&place=quba');
  }
});

test('renders an English-only description with an Urdu placeholder', async () => {
  const {context} = await loadPage('place');
  context.container = new Element(); context.container.dataset.destination = "madinah";
  context.places = [{...data['data/madinah.json'][4], english: 'Example', urdu: undefined}];
  vm.runInContext("renderPlaces(container, {content: {kind: 'place'}}, places)", context);
  assert.equal(context.container.children[0].fields['[data-field="urdu"]'].textContent, 'اردو تفصیل جلد شامل کی جائے گی۔');
});

test('missing content messages remain visible without displaying empty fields', () => {
  const template = fs.readFileSync('templates.html', 'utf8');
  const css = fs.readFileSync('styles.css', 'utf8');
  assert.match(template, /data-field="placeholder-label" data-i18n="imageSoon">Image coming soon/);
  assert.match(template, /data-field="description-empty" hidden data-i18n="descriptionSoon">Description coming soon/);
  assert.match(css, /\.place-image\[hidden\],[\s\S]*?\.description-grid\[hidden\]\s*\{\s*display:\s*none/);
});

test('Madinah map links match the supplied URLs by location code', () => {
  const expected = {
    'MED-QUBA': 'SH9X9YQdMf5zYoNH7', 'MED-JUMMA': 'u8TGoWEyUQp3eMUp8',
    'MED-QIBLAT': 'FniuW7U3XhHsnriS9', 'MED-GHAMAMA': '6FNSMnKMmpZGmiwS6',
    'MED-SAQIA': '4WcJY2xV8i1d1fHT9', 'MED-UMAR': '4a4qVUa49Le6cQnAA',
    'MED-KAB-ASHRAF': 'BCspXKzvBEVFChHy8', 'MED-SHAYKHAIN': 'Bvg6KFKvweJ4NaaU7',
    'MED-UHUD': '9iXEReg7LvvTQdqU9', 'MED-RUMA': 'SaisKPuBdzHKNkVr8',
    'MED-FASIH': 'A6F8JfAfKWPEUQxc6', 'MED-RAYA': 'KcWNNMFRQTv7zPPo9',
    'MED-SABA': 'iuy5qYSdj69uD7B6A', 'MED-FATAH': 'FQccRvXhehsB4b8D7',
    'MED-UTBAN': '58oY6e86PCrm3BU66', 'MED-BANU-UNAIF': 'kAi9KiVJ9TmNNdgq6',
    'MED-MUSTARAH': 'htubBMwxPwy3X4Ld8', 'MED-ABUZAR': 'DM47iRnR1nqCc9jz5',
    'MED-IJABA': 'fynkguSA1672jjsD7', 'MED-BANU-ZAFAR': 'mqCjupjqLKMXPzvn8',
    'MED-SABQ': '8Cf44FcngkxwJETy5', 'MED-SAQIFAH': '7Zogpi26hxu3v4Kw7',
    'MED-MINARTEEN': 'Dnp821SuW7B7PMZu9', 'MED-ARES-WELL': 'eK96DyGX7t2p58X19',
    'MED-UTHMAN-WELL': 'oNodQTQT3q7wQxkW9', 'MED-GHARS-WELL': 'HWghDSW3XnnSTmWm8',
    'MED-KHAAKE-SHIFA': 'sj6GjPCsvNyqRb2q6'
  };
  const places = data['data/madinah.json'];
  assert.equal(places.length, Object.keys(expected).length + 1);
  for (const place of places) {
    if (place.sourceCode === 'MED-TOOBA') assert.equal(place.mapUrl, undefined);
    else assert.equal(place.mapUrl, `https://maps.app.goo.gl/${expected[place.sourceCode]}`);
  }
});

test('place template announces its title without a preview label', () => {
  const template = fs.readFileSync('templates.html', 'utf8');
  assert.doesNotMatch(template, /Design preview|data-field="count"/i);
  assert.doesNotMatch(template, /More places will be added later\./);
  assert.match(template, /data-field="name" aria-live="polite"/);
  assert.match(template, /aria-label="Show more description"/);
  assert.match(fs.readFileSync('styles.css', 'utf8'), /-webkit-line-clamp:\s*3/);
});

test('long bilingual descriptions preserve paragraphs and use a local Urdu font', () => {
  for (const place of data['data/madinah.json'].filter(place => place.english !== undefined)) {
    assert.ok(place.english.length > 0);
    assert.ok(place.urdu.length > 0);
  }
  assert.ok(data['data/madinah.json'][0].urdu.includes('\n\n'));
  const css = fs.readFileSync('styles.css', 'utf8');
  const template = fs.readFileSync('templates.html', 'utf8');
  assert.match(css, /white-space:\s*pre-line/);
  assert.match(css, /assets\/fonts\/noto-naskh-arabic\.woff2/);
  assert.match(template, /data-field="urdu" lang="ur" dir="rtl"/);
  assert.equal(fs.readFileSync('assets/fonts/noto-naskh-arabic.woff2').subarray(0, 4).toString(), 'wOF2');
});
