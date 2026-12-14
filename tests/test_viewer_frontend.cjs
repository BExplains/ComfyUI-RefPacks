const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let extension;
const pending = [];
const elements = [];
const menus = [];
let toolbarButton;
let chainRequest;
let chainResponseStatus = 200;
let preparedNode;
const cachedOutputs = {};
const documentListeners = {};
const viewportListeners = new Set();
const window = { innerWidth: 1280, innerHeight: 800,
  addEventListener(type, fn) { if (type === "resize") viewportListeners.add(fn); },
  removeEventListener(_, fn) { viewportListeners.delete(fn); },
};
const document = {
  body: { append(element) { element.isConnected = true; (element.popover ? menus : elements).push(element); } },
  createElement(tag) {
    const listeners = {};
    return {
      tag, style: {}, children: [], listeners,
      getBoundingClientRect() {
        const left = parseFloat(this.style.left) || 0, top = parseFloat(this.style.top) || 0;
        const width = parseFloat(this.style.width) || 0, height = parseFloat(this.style.height) || 0;
        return { left, top, width, height, right: left + width, bottom: top + height };
      },
      setPointerCapture() {},
      focus() { this.focused = true; },
      matches() { return this.popoverOpen ?? false; },
      showPopover() { this.popoverOpen = true; listeners.toggle?.({newState: 'open'}); },
      hidePopover() { this.popoverOpen = false; listeners.toggle?.({newState: 'closed'}); },
      append(...children) {
        this.children.push(...children);
        if (tag === 'select' && this.value === undefined) this.value = children[0].value;
      },
      addEventListener(name, fn) { listeners[name] = fn; },
      showModal() { this.open = true; },
      close() { this.open = false; pending.push(() => listeners.close?.()); },
      remove() { this.removed = true; this.isConnected = false; },
    };
  },
  addEventListener(name, fn) { documentListeners[name] = fn; },
};
const code = fs.readFileSync(path.join(__dirname, '../web/viewer.js'), 'utf8').replace(/^import .*;\r?\n/gm, '')
  .replaceAll('import.meta.url', JSON.stringify('http://localhost/extensions/refpacks/viewer.js'));
const defaults = fs.readFileSync(path.join(__dirname, '../web/viewer/defaults.mjs'), 'utf8').replaceAll('export ', '');
vm.runInNewContext(defaults + '\n' + code, {
  app: {
    registerExtension(value) { extension = value; },
    nodeOutputs: cachedOutputs,
    menu: { settingsGroup: { element: { before(button) { toolbarButton = button; } } } },
  },
  api: {
    apiURL: value => '/api' + value,
    async fetchApi(url, options) {
      chainRequest = { url, recipe: JSON.parse(options.body) };
      return { status: chainResponseStatus, ok: chainResponseStatus === 200,
        async text() { return `${chainResponseStatus}: Method Not Allowed`; },
        async json() { return { token: 'chain-result', groups: 2 }; } };
    },
  },
  document, window, URLSearchParams, URL,
  async prepareRefPack(node) {
    preparedNode = node;
    node._refpacksViewer = [{ token: 'prepared', direction: 'Output', kind: 'asset' }];
  },
  Image: class {
    complete = true;
    naturalWidth = 400;
    addEventListener() {}
  },
});
class Node {
  constructor() {
    this.size = [300, 200];
    this.flags = {};
    this.title = 'Load RefPack';
    this.comfyClass = 'BExplainsLoadRefPack';
    this.widgets = [{ name: 'filename', value: 'folder/a b.safetensors' }];
  }
  onExecuted() { this.originalExecuted = true; }
  onMouseDown() { return 'original'; }
}
extension.beforeRegisterNodeDef(Node, { input: { hidden: { refpacks_viewer_id: 'UNIQUE_ID' } } });
const node = new Node();
assert.equal(node.onMouseDown({ button: 0 }, [20, 10]), 'original');
assert.equal(node.onMouseDown({ button: 0 }, [285, -12]), true);
assert.equal(elements[0].open, true);
const frame = elements[0].children[1];
assert.equal(frame.tag, 'iframe');
assert.equal(frame.src, '/api/refpacks/viewer/index.html?kind=asset&filename=folder%2Fa+b.safetensors');
node.onExecuted({ refpacks_viewer: [{ token: 'snapshot', label: 'Output' }] });
assert.equal(node.originalExecuted, true);
node.comfyClass = 'BExplainsH3EncodeImages';
node.onMouseDown({ button: 0 }, [285, -12]);
assert.equal(elements[1].children[1].src, '/api/refpacks/viewer/index.html?token=snapshot');
pending.forEach(fn => fn());
assert.equal(elements[0].removed, true);
assert.equal(elements[1].removed, undefined, 'Closing the previous dialog must not remove its replacement');
const options = [];
node.getExtraMenuOptions(null, options);
assert.equal(options[0].content, 'Open RefPack Viewer…');
const native = new Node();
native.addTitleButton = function(button) {
  this.button = { ...button, visible: true, height: 24, yOffset: 0, draw() { this.hitboxUpdated = true; } };
  return this.button;
};
native.onNodeCreated();
assert.equal(native.button.name, 'refpacks_viewer');
const drawn = [];
native.button.draw({ save() {}, restore() {}, drawImage(...args) { drawn.push(args); } }, 20, 20);
assert.equal(native.button.hitboxUpdated, true, 'Keep the native title-button hit area');
assert.equal(native.button.text, 'ⓘ', 'Keep text-based native hit geometry while painting the logo');
assert.match(drawn[0][0].src, /brand\/refpacks-icon-color\.svg$/);
assert.equal(native.onMouseDown({ button: 0 }, [285, -12]), 'original');
native.onTitleButtonClick(native.button);
assert.equal(elements[2].open, true);
class Other {}
extension.beforeRegisterNodeDef(Other, { input: {} });
assert.equal(Other.prototype.onMouseDown, undefined);
extension.setup();
let prevented = false;
let stopped = false;
documentListeners.dragover({ dataTransfer: { types: ['Files'] }, preventDefault() { prevented = true; } });
assert.equal(prevented, true);
documentListeners.drop({ dataTransfer: { files: [{ name: 'local.safetensors' }] },
  preventDefault() {}, stopImmediatePropagation() { stopped = true; } });
assert.equal(stopped, true, 'RefPack drops must not also reach workflow import handlers');
assert.equal(elements[3].children[1].src, '/api/refpacks/viewer/index.html');
assert.equal(toolbarButton.ariaLabel, 'RefPacks menu');
const firstButton = toolbarButton;
extension.setup();
assert.equal(toolbarButton, firstButton, 'Reuse the launcher when setup is repeated');
toolbarButton.onclick();
assert.equal(elements.length, 4, 'The toolbar icon opens a submenu, not the Viewer');
assert.equal(menus[0].children.length, 1);
assert.equal(menus[0].children[0].textContent, 'Viewer');
assert.equal(toolbarButton.ariaExpanded, 'true');
toolbarButton.onclick();
assert.equal(menus[0].popoverOpen, false);
toolbarButton.onclick();
menus[0].children[0].onclick();
assert.equal(toolbarButton.ariaExpanded, 'false');
assert.equal(elements[4].children[1].src, '/api/refpacks/viewer/index.html');
assert.equal(elements[4].children[0].children[1].textContent, 'RefPack Viewer · local files');
assert.equal(toolbarButton.children.length, 1, 'The toolbar launcher has no text label');
assert.match(toolbarButton.children[0].style.mask, /brand\/refpacks-icon-white\.svg/);
assert.match(elements[4].children[0].children[0].src, /brand\/refpacks-icon-color\.svg$/);
// Drag and resize stay within the viewport, and only a backdrop click dismisses.
const movable = elements[4];
const bar = movable.children[0];
const resize = movable.children.at(-1);
const pointer = { pointerId: 1, button: 0, clientX: 200, clientY: 100,
  target: { closest() { return null; } }, preventDefault() {} };
bar.listeners.pointerdown(pointer);
bar.listeners.pointermove({ pointerId: 1, clientX: -1000, clientY: -1000 });
assert.equal(movable.getBoundingClientRect().left, 8);
assert.equal(movable.getBoundingClientRect().top, 8);
bar.listeners.pointerup();
resize.listeners.pointerdown(pointer);
resize.listeners.pointermove({ pointerId: 1, clientX: -1000, clientY: -1000 });
assert.equal(movable.getBoundingClientRect().width, 560);
assert.equal(movable.getBoundingClientRect().height, 320);
resize.listeners.pointermove({ pointerId: 1, clientX: 10000, clientY: 10000 });
assert.equal(movable.getBoundingClientRect().right, 1272);
assert.equal(movable.getBoundingClientRect().bottom, 792);
resize.listeners.pointercancel();
assert.equal(movable.children[1].style.pointerEvents, '');
window.innerWidth = 480; window.innerHeight = 300;
for (const fit of viewportListeners) fit();
assert.equal(movable.getBoundingClientRect().width, 464);
assert.equal(movable.getBoundingClientRect().height, 284);
const inside = { target: movable, clientX: 100, clientY: 100 };
movable.listeners.pointerdown(inside); movable.listeners.click(inside);
assert.equal(movable.open, true);
const outside = { target: movable, clientX: 0, clientY: 0 };
movable.listeners.pointerdown(outside); movable.listeners.click(outside);
assert.equal(movable.open, false);
window.innerWidth = 1280; window.innerHeight = 800;
async function testChain() {
  const load1 = new Node();
  const load2 = new Node();
  load2.widgets[0].value = 'outfit.safetensors';
  const add1 = new Node();
  const add2 = new Node();
  for (const [node, role] of [[add1, 'character'], [add2, 'outfit']]) {
    node.comfyClass = 'BExplainsAddRefPack';
    node.widgets = [{ name: 'role', value: role }];
  }
  const nodes = { load1, load2, add1, add2 };
  const graph = { getNodeById: id => nodes[id], links: {
    1: { origin_id: 'load1' }, 2: { origin_id: 'load2' }, 3: { origin_id: 'add1' },
  } };
  Object.values(nodes).forEach(node => { node.graph = graph; });
  add1.inputs = [{ name: 'refpack', link: 1 }];
  add2.inputs = [{ name: 'refpack', link: 2 }, { name: 'references', link: 3 }];
  add2.onTitleButtonClick({ name: 'refpacks_viewer' });
  const modal = elements.at(-1);
  const frame = modal.children.find(child => child.tag === 'iframe');
  assert.equal(frame.hidden, true, 'Do not show the empty file viewer while a chain is loading');
  await new Promise(setImmediate);
  assert.equal(chainRequest.url, '/refpacks/inspect/chain');
  assert.equal(chainRequest.recipe.role, 'outfit');
  assert.equal(chainRequest.recipe.references.role, 'character');
  assert.equal(chainRequest.recipe.pack.filename, 'outfit.safetensors');
  assert.equal(chainRequest.recipe.references.pack.filename, 'folder/a b.safetensors');
  assert.equal(frame.src, '/api/refpacks/viewer/index.html?token=chain-result&context=chain&added=2');
  assert.equal(frame.hidden, false);
  for (const status of [404, 405]) {
    chainResponseStatus = status;
    add2.onTitleButtonClick({ name: 'refpacks_viewer' });
    await new Promise(setImmediate);
    assert.match(elements.at(-1).children[1].textContent, /Restart ComfyUI/);
    assert.match(elements.at(-1).children[1].textContent, /without running the workflow/);
    assert.equal(elements.at(-1).children[2].hidden, true);
  }
  chainResponseStatus = 200;
  // Restored execution UI data is usable even without another onExecuted event.
  load2.comfyClass = 'BExplainsH3EncodeImages';
  load2.id = 99;
  cachedOutputs[99] = { refpacks_viewer: [{ token: 'restored', direction: 'Output', kind: 'asset' }] };
  add2.onTitleButtonClick({ name: 'refpacks_viewer' });
  await new Promise(setImmediate);
  assert.equal(chainRequest.recipe.pack.token, 'restored');
  delete cachedOutputs[99];
  add2.onTitleButtonClick({ name: 'refpacks_viewer' });
  await new Promise(setImmediate);
  assert.match(elements.at(-1).children[1].textContent, /Prepare .* first/);
  assert.equal(elements.at(-1).children[2].hidden, true);
  load2._refpacksCanPrepare = true;
  add2.onTitleButtonClick({ name: 'refpacks_viewer' });
  await new Promise(setImmediate);
  const action = elements.at(-1).children[1].children[0];
  assert.equal(action.textContent, 'Prepare RefPack');
  await action.onclick();
  await new Promise(setImmediate);
  assert.equal(preparedNode, load2);
  assert.equal(chainRequest.recipe.pack.token, 'prepared');
  const encoder = new Node();
  encoder._refpacksCanPrepare = true;
  const prepareOptions = [];
  encoder.getExtraMenuOptions(null, prepareOptions);
  assert.equal(prepareOptions[1].content, 'Prepare RefPack');
  console.log('Viewer launchers, connected chains, added-pack focus, restored snapshots and unavailable outputs passed.');
}
testChain().catch(error => { console.error(error); process.exitCode = 1; });
