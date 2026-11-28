'use strict';

// Run with: node tests/motion.test.cjs
// Execute the app's own builders and animation functions; no browser or packages required.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
assert.ok(script, 'Application script is present');
new vm.Script(script);

function section(start, end) {
  const first = script.indexOf(start), last = script.indexOf(end, first);
  assert.ok(first >= 0 && last > first, `Application section: ${start}`);
  return script.slice(first, last);
}

// Minimal SVG DOM: retain attributes and child groups, without parsing/rendering SVG markup.
class Element {
  constructor(tagName = 'g') {
    this.tagName = tagName.toLowerCase(); this.attributes = {}; this.children = [];
    this.innerHTML = ''; this.textContent = ''; this.style = {}; this.listeners = new Map();
    this.dataset = new Proxy({}, { set: (data, key, value) => {
      data[key] = String(value);
      this.attributes['data-' + key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())] = String(value);
      return true;
    } });
    this.classList = {
      contains: name => this.className.split(/\s+/).includes(name),
      add: (...names) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...names])].join(' '); },
      remove: (...names) => { this.className = this.className.split(/\s+/).filter(name => !names.includes(name)).join(' '); },
      toggle: (name, force) => {
        const on = force ?? !this.classList.contains(name);
        this.classList[on ? 'add' : 'remove'](name); return on;
      },
    };
  }
  get className() { return this.attributes.class || ''; }
  set className(value) { this.attributes.class = String(value); }
  setAttribute(key, value) {
    this.attributes[key] = String(value);
    if (key === 'id') nodes.set(String(value), this);
    if (key.startsWith('data-')) this.dataset[key.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value);
  }
  getAttribute(key) { return this.attributes[key] ?? null; }
  appendChild(child) { this.children.push(child); return child; }
  append(...children) {
    for (const child of children) {
      if (typeof child === 'string') { const text = new Element('#text'); text.textContent = child; this.appendChild(text); }
      else this.appendChild(child);
    }
  }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }
  replaceChildren(...children) { this.children = children; this.innerHTML = ''; }
  querySelectorAll(selector) {
    const attribute = selector.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
    const tag = selector.match(/^[a-z][\w-]*$/i);
    assert.ok(attribute || tag, `Unsupported test DOM query: ${selector}`);
    const found = [];
    for (const child of this.children) {
      const value = attribute && child.getAttribute(attribute[1]);
      if (attribute ? value !== null && (attribute[2] === undefined || value === attribute[2]) : child.tagName === tag[0]) found.push(child);
      found.push(...child.querySelectorAll(selector));
    }
    return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}
const nodes = new Map();
const document = {
  createElement(tagName) { return new Element(tagName); },
  createElementNS(namespace, tagName) { return new Element(tagName); },
  createTextNode(value) { const node = new Element('#text'); node.textContent = value; return node; },
  getElementById(id) { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); },
  querySelectorAll(selector) {
    return [...new Set([...nodes.values()].flatMap(node => node.querySelectorAll(selector)))];
  },
};
const context = vm.createContext({ document });
vm.runInContext(
  script.slice(0, script.indexOf('/* UI and animation engine.')) +
  section('const svg=', 'function toast(') +
  section('const toolDrawings=', 'const toolEls={}') +
  section('function atProp(', 'function paintScene(') +
  section('const lerp=', 'function drawRoutes(') + `
  let steps=[],index=0,course='',activePaths={},fromScene,toScene,renderScene;
  let moveDuration=0,moveElapsed=0,elapsed=0;
  // Room rendering and transport state are outside this SVG/data test.
  function paintScene(){}
  function drawRoutes(){}
  function setPlaying(){}
  globalThis.app={
    COURSES,SCENARIOS,TOOL_KIND_LABELS,toolDrawings,collectToolItems,atProp,
    motionMarkup,roomToolPosition,primaryRoomTool,
    build(id,scenario){return id==='kagetsu'?buildStory(scenario):id==='koicha'?buildKoicha():buildAdditional(id)},
    interpolate(a,b,t,paths){activePaths=paths;return interpolateScene(a,b,t)},
    phase(lesson,i,t){
      steps=lesson;index=i;elapsed=99999;
      setScenePhase(t);return {scene:renderScene,elapsed};
    },
    route(lesson,id,i,tool){
      steps=lesson;course=id;index=i;
      toolItems=collectToolItems(steps[i],steps[Math.max(0,i-1)].scene,id);selectedTool=tool;
      drawToolRoute();return document.getElementById('toolRoutes');
    }
  };`,
  context,
);
const app = context.app;
const lessons = Object.keys(app.COURSES).flatMap(id =>
  (id === 'kagetsu' ? Object.keys(app.SCENARIOS) : [undefined]).map(scenario => ({
    id, scenario, steps: app.build(id, scenario), label: `${id}${scenario ? '/' + scenario : ''}`,
  })),
);
const originalLessons = JSON.stringify(lessons);
const originalCourses = JSON.stringify(app.COURSES);
const plain = value => JSON.parse(JSON.stringify(value));
const properties = scene => ({ ...scene.extras, bowl: scene.bowl, cloth: scene.cloth, box: scene.box });
const close = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-8, `${label}: ${actual} ≠ ${expected}`);
let sceneCount = 0, interpolationCount = 0, routeCount = 0;

for (const lesson of lessons) {
  assert.ok(lesson.steps.length > 0, lesson.label);
  assert.equal(new Set(lesson.steps.map(step => step.id)).size, lesson.steps.length, `${lesson.label}: unique IDs`);
  for (let i = 0; i < lesson.steps.length; i++) {
    const step = lesson.steps[i], before = lesson.steps[Math.max(0, i - 1)].scene, after = step.scene;
    const label = `${lesson.label}/${step.id}`;
    const paths = Object.fromEntries(Object.entries(step.moves || {}).map(([who, points]) =>
      [who, [{ x: before.people[who].x, y: before.people[who].y }, ...points]],
    ));
    const items = app.collectToolItems(step, before, lesson.id);
    for (const item of items) {
      assert.ok(app.TOOL_KIND_LABELS[item.kind], `${label}: known kind ${item.kind}`);
      assert.ok(app.toolDrawings[item.id] || ['bowl', 'cloth', 'box', 'kama'].includes(item.id), `${label}: known tool ${item.id}`);
      if (item.actor) assert.ok(after.people[item.actor], `${label}: valid actor ${item.actor}`);
      assert.ok(item.detail && item.fromLabel && item.toLabel, `${label}: tool explanation`);
      const drawing = app.route(lesson.steps, lesson.id, i, item.id);
      const arrow = drawing.querySelector('[class="tool-route"]');
      if (item.from?.visible && item.to?.visible && item.moved && item.kind !== 'rest') {
        assert.ok(arrow, `${label}: moving tool has a room route`);
        assert.equal(arrow.getAttribute('marker-end'), 'url(#roomToolArrow)', `${label}: route points to destination`);
        assert.ok(drawing.querySelector('[data-motion-icon]')?.innerHTML, `${label}: previous position has a tool icon`);
      } else {
        assert.equal(arrow, null, `${label}: no invented movement for a stationary tool`);
      }
      for (const element of [drawing, ...drawing.children]) {
        for (const value of Object.values(element.attributes)) {
          assert.doesNotMatch(value, /NaN|Infinity|undefined/, `${label}: finite room drawing`);
        }
      }
      routeCount++;
    }
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const scene = app.interpolate(before, after, t, paths);
      for (const [who, person] of Object.entries(scene.people)) {
        for (const key of ['x', 'y', 'a']) assert.ok(Number.isFinite(person[key]), `${label}/${t}: ${who}.${key}`);
      }
      for (const [id, prop] of Object.entries(properties(scene))) {
        if (!prop) continue;
        const rendered = app.atProp(prop, scene, id === 'cloth');
        for (const key of ['x', 'y']) assert.ok(Number.isFinite(rendered[key]), `${label}/${t}: ${id}.${key}`);
        for (const key of ['alpha', 'angle']) if (key in prop) assert.ok(Number.isFinite(prop[key]), `${label}/${t}: ${id}.${key}`);
        if ('alpha' in prop) assert.ok(prop.alpha >= 0 && prop.alpha <= 1, `${label}/${t}: opacity range`);
        if (prop.owner) assert.ok(scene.people[prop.owner], `${label}/${t}: owner exists`);
      }
      if ('kamaShift' in scene) assert.ok(Number.isFinite(scene.kamaShift), `${label}/${t}: kettle position`);
      if (t === 1) assert.deepEqual(plain(scene), plain(after), `${label}: exact final scene`);
      interpolationCount++;
    }
    const first = app.phase(lesson.steps, i, 0);
    assert.equal(first.elapsed, 0, `${label}: replay resets elapsed time`);
    for (const [who, person] of Object.entries(before.people)) {
      close(first.scene.people[who].x, person.x, `${label}: ${who} start x`);
      close(first.scene.people[who].y, person.y, `${label}: ${who} start y`);
    }
    sceneCount++;
  }
}

function example(course, stepId) {
  const lesson = lessons.find(lesson => lesson.id === course);
  const i = lesson.steps.findIndex(step => step.id === stepId);
  assert.ok(i > 0, `Regression example exists: ${stepId}`);
  return {
    before: lesson.steps[i - 1].scene,
    at: t => app.phase(lesson.steps, i, t).scene,
  };
}

// Carrying an introduced bowl follows the host, while a waiting bowl stays put until pickup.
const carrying = example('koicha', 'koicha-6');
for (const t of [0.25, 0.5, 0.75]) {
  const scene = carrying.at(t), bowl = app.atProp(scene.bowl, scene);
  assert.equal(scene.bowl.owner, 'E');
  close(bowl.x, scene.people.E.x, 'Carried bowl x');
  close(bowl.y, scene.people.E.y - 45, 'Carried bowl y');
  assert.ok(scene.bowl.alpha > 0 && scene.bowl.alpha < 1, 'Introduced bowl fades in');
  const marker = app.roomToolPosition(scene, 'bowl', 'koicha');
  close(marker.x, bowl.x, 'Carried bowl marker x');
  close(marker.y, bowl.y, 'Carried bowl marker y');
}
const pickup = example('usucha', 'usucha-22');
for (const t of [0, 0.25, 0.5, 0.75]) {
  const scene = pickup.at(t), bowl = app.atProp(scene.bowl, scene);
  close(bowl.x, pickup.before.bowl.x, 'Waiting bowl x');
  close(bowl.y, pickup.before.bowl.y, 'Waiting bowl y');
  const marker = app.roomToolPosition(scene, 'bowl', 'usucha');
  close(marker.x, bowl.x, 'Waiting bowl marker x');
  close(marker.y, bowl.y, 'Waiting bowl marker y');
}
assert.equal(pickup.at(1).bowl.owner, 'A', 'Guest receives bowl');
close(example('tsubokazari', 'tsubokazari-1081').at(0.5).extras.jar.angle, 45, 'Jar half-turn');
close(example('bontemae', 'bontemae-117').at(0.5).extras.tetsubin.angle, -9, 'Iron kettle half-tilt');
close(example('gozumi', 'gozumi-1071').at(0.5).kamaShift, 0.5, 'Kettle halfway raised');

// Highlight the vessel's intermediate position, not the final kettleAway flag.
const raising = example('gozumi', 'gozumi-1071');
for (const t of [0, 0.25, 0.5, 0.75, 1]) {
  const marker = app.roomToolPosition(raising.at(t), 'kama', 'gozumi');
  close(marker.x, 634 + 135 * t, 'Rising kettle marker x');
  close(marker.y, 240 + 80 * t, 'Rising kettle marker y');
}
const visible = plain(pickup.at(1));
for (const prop of [null, { x: 10, y: 20, visible: false }, { x: 10, y: 20, visible: true, alpha: 0 }, { x: NaN, y: 20, visible: true }]) {
  assert.equal(app.roomToolPosition({ ...visible, bowl: prop }, 'bowl', 'usucha'), null, 'Missing, hidden or invalid bowl has no marker');
}
assert.equal(app.roomToolPosition(null, 'bowl', 'usucha'), null, 'Missing scene has no marker');
assert.equal(app.roomToolPosition(visible, null, 'usucha'), null, 'No selected tool has no marker');
assert.equal(app.roomToolPosition({ ...visible, extras: { chasen: { x: 10, y: 20, visible: true } } }, 'chasen', 'kagetsu'), null, 'Unpositioned flower-game tools are not falsely highlighted');

const stationary = { id: 'bowl', kind: 'inspect', moved: false };
const moving = { id: 'box', kind: 'move', moved: true };
const explicit = { id: 'chasen', kind: 'whisk', moved: false, isPrimary: true };
assert.equal(app.primaryRoomTool([stationary, moving, explicit]), explicit, 'Explicit lesson action takes priority over travel');
assert.equal(app.primaryRoomTool([stationary, moving]), moving, 'Moving tool takes priority when no explicit action exists');
assert.equal(app.primaryRoomTool([stationary, { ...moving, kind: 'rest' }]), stationary, 'Observation does not imply movement');
assert.equal(app.primaryRoomTool([stationary]), stationary, 'First tool is the stationary fallback');
assert.equal(app.primaryRoomTool([]), null, 'Empty scenes have no primary tool');

// The room animation preserves the bowl contents before and after pouring.
const filling = example('bontemae', 'bontemae-117');
assert.match(app.motionMarkup('bowl', filling.at(0).bowl), /#ded8be/, 'Receiving bowl starts empty');
assert.match(app.motionMarkup('bowl', filling.at(1).bowl), /#b5c8ba/, 'Receiving bowl ends with water');
const emptying = example('bontemae', 'bontemae-120');
assert.match(app.motionMarkup('bowl', emptying.at(0).bowl), /#b5c8ba/, 'Pouring bowl starts with water');
assert.match(app.motionMarkup('bowl', emptying.at(1).bowl), /#ded8be/, 'Pouring bowl ends empty');

assert.equal(JSON.stringify(lessons), originalLessons, 'Animation and diagrams do not mutate lesson scenes');
assert.equal(JSON.stringify(app.COURSES), originalCourses, 'Course metadata is unchanged');
console.log(`PASS: ${Object.keys(app.COURSES).length} courses, ${sceneCount} scenes, ${interpolationCount} interpolations, ${routeCount} room routes; replay, pickup, rotation, liquid and current-tool focus regressions checked.`);
