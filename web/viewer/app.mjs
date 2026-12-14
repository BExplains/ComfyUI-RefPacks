import { inspect, frame, audio, tokenFields } from "./refpack.mjs";
import { example } from "./example.mjs";
import { nodeFile } from "./bridge.mjs";
import { frameTimes, frameDelay } from "./playback.mjs";

const byId = id => document.getElementById(id);
const content = byId("content");
const work = byId("work");
const input = byId("file");
const tabs = [...document.querySelectorAll("[data-view]")];
const names = { image: "Image", video: "Video", audio: "Audio" };
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const state = { generation: 0, view: "references", filter: "all", query: "", group: null };
const params = new URLSearchParams(location.search);
let chainList;
let gallery;
let detail;
let observer;
let audioUrl;
let videoUrl;
let stopVideo = () => {};

function el(tag, className, text) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (text !== undefined) result.textContent = text;
  return result;
}
function button(text, run, className) {
  const control = el("button", className, text);
  control.type = "button";
  control.addEventListener("click", run);
  return control;
}
function chip(text) { return el("code", "chip", text); }
function display(value) { return typeof value === "string" ? value : JSON.stringify(value, null, 2); }
function named(record) { return [record.label, record.name].find(value => typeof value === "string" && value.trim()); }
function kind(entry) { return names[entry.kind] ?? "Unsupported entry"; }
function label(entry) { return named(entry.record) ?? kind(entry) + " " + entry.inGroup; }
function size(bytes) {
  for (const [cutoff, unit] of [[1024 ** 3, "GiB"], [1024 ** 2, "MiB"], [1024, "KiB"]]) if (bytes >= cutoff) return number.format(bytes / cutoff) + " " + unit;
  return Number.isFinite(bytes) ? bytes + " B" : "—";
}
function setError(message) {
  byId("error").textContent = message;
  byId("error").hidden = !message;
}
function loading(active) {
  byId("drop-title").textContent = active ? "Opening your RefPack…" : "Drop a RefPack here";
  work.setAttribute("aria-busy", String(active));
  for (const button of document.querySelectorAll("[data-open], #example")) button.disabled = active;
}
function revoke() {
  stopVideo();
  stopVideo = () => {};
  if (videoUrl) URL.revokeObjectURL(videoUrl);
  videoUrl = undefined;
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = undefined;
}
function badge() {
  const count = state.pack?.issues.length ?? 0;
  byId("issue-count").hidden = count === 0;
  byId("issue-count").textContent = count;
}
function report(pack, entry, type, key, message) {
  if (state.pack !== pack) return;
  pack.add(type, entry.path + "." + key, message);
  badge();
}

async function open(file) {
  if (!file) return;
  const generation = ++state.generation;
  setError("");
  if (!file.name.toLowerCase().endsWith(".safetensors")) {
    loading(false);
    setError("Choose a RefPack with the .safetensors extension.");
    return;
  }
  loading(true);
  try {
    const pack = await inspect(file);
    if (generation !== state.generation) return;
    const added = !(file instanceof File) && params.has("added") ? Number(params.get("added")) : null;
    Object.assign(state, { pack, added, entry: pack.groups.find(group => group.position === added)?.entries[0] ?? pack.entries[0],
      view: pack.entries.length ? "references" : "diagnostics", filter: "all", query: "", group: null });
    byId("welcome").hidden = true;
    work.hidden = false;
    renderHeader();
    render();
    byId("pack-title").focus();
    byId("status").textContent = "Opened " + pack.name + ". " + pack.entries.length + " references.";
  } catch (error) {
    if (generation === state.generation) setError(error.message);
  } finally {
    if (generation === state.generation) loading(false);
  }
}
function close() {
  state.generation++;
  state.pack = state.entry = undefined;
  observer?.disconnect();
  revoke();
  byId("summary").replaceChildren();
  content.replaceChildren();
  work.hidden = true;
  byId("welcome").hidden = false;
  input.value = "";
  setError("");
  loading(false);
  byId("status").textContent = "RefPack closed.";
  byId("welcome").querySelector("[data-open]").focus();
}
async function renderDefaults(pack, heading) {
  if (pack.bundle || !pack.file.defaults) return;
  try {
    const data = await pack.file.defaults();
    if (!data || state.pack !== pack) return;
    const section = el("section", "pack-defaults");
    section.append(el("h2", "", "Defaults"));
    let active;
    for (const [field, label] of [["alias", "Default Alias"], ["role", "Default Role"]]) {
      const row = el("div", "actions");
      const value = data.values[field] || "";
      const title = el("span", "", label);
      function show() {
        row.replaceChildren(title, el("strong", "", value || "Unset"), button("Edit", edit));
      }
      function edit() {
        if (active) return;
        active = true;
        for (const b of section.querySelectorAll("button")) b.disabled = true;
        const control = el(field === "role" ? "select" : "input");
        control.setAttribute("aria-label", label);
        if (field === "role") {
          control.add(new Option("Unset", ""));
          for (const role of data.roles) control.add(new Option(role, role));
        }
        control.value = value;
        const save = button("Save", async () => {
          save.disabled = true;
          try {
            const result = await pack.file.defaults({field, value: control.value, revision: data.revision});
            parent.postMessage({type: "refpacks-default", filename: params.get("filename"), ...result}, location.origin);
            if (state.pack === pack) await open(await nodeFile(location.search));
          } catch (error) {
            save.disabled = false;
            if (state.pack === pack) setError(error.message);
          }
        });
        row.replaceChildren(title, control, save, button("Cancel", () => {
          if (save.disabled) return;
          active = false;
          show();
          for (const b of section.querySelectorAll("button")) b.disabled = false;
        }));
        control.focus();
      }
      show();
      section.append(row);
    }
    heading.append(section);
  } catch (error) {
    if (state.pack === pack) setError(error.message);
  }
}

function renderHeader() {
  const pack = state.pack;
  const name = el("h1", "", pack.name);
  name.id = "pack-title";
  name.tabIndex = -1;
  const line = el("p", "muted");
  line.append(el("span", "", pack.file.name), el("span", "", size(pack.file.size)), el("span", "", pack.entries.length + (pack.entries.length === 1 ? " reference" : " references")), chip("Format v1"));
  if (pack.bundle) line.append(chip(pack.groups.length + (pack.groups.length === 1 ? " pack group" : " pack groups")));
  if (typeof pack.target === "string" && pack.target) line.append(chip(pack.target));
  const heading = el("div");
  const executed = new URLSearchParams(location.search).has("token") && !(pack.file instanceof File);
  heading.append(el("p", "kicker", pack.bundle ? (executed ? (params.get("context") === "chain" ? "Connected reference chain" : "Executed reference set") : "Saved reference set") : "RefPack asset"), name, line);
  const actions = el("div", "actions");
  const choose = button("Open file", () => input.click());
  choose.dataset.open = "";
  actions.append(choose, button("Close pack", close));
  byId("summary").replaceChildren(heading, actions);
  renderDefaults(pack, heading);
}
function render() {
  observer?.disconnect();
  revoke();
  content.replaceChildren();
  for (const tab of tabs) {
    if (state.view === tab.dataset.view) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  badge();
  switch (state.view) {
    case "references": references(); break;
    case "tensors": inventory(); break;
    case "metadata": metadata(); break;
    case "diagnostics": diagnostics(); break;
  }
}
function references() {
  if (state.pack.bundle) {
    chainList = el("section", "panel chain-list");
    chainList.setAttribute("aria-label", "Packs in reference chain");
    content.append(chainList);
    renderChainList();
  }
  const layout = el("div", "layout");
  const left = el("div");
  const tools = el("div", "tools");
  const filters = el("div", "filters");
  for (const [type, label] of [["all", "All"], ["image", "Images"], ["video", "Video"], ["audio", "Audio"]]) {
    if (type !== "all" && !state.pack.entries.some(entry => entry.kind === type)) continue;
    const item = button(label, () => {
      state.filter = type;
      for (const filter of filters.children) filter.setAttribute("aria-pressed", String(filter === item));
      renderGallery(true);
    });
    item.setAttribute("aria-pressed", String(type === state.filter));
    filters.append(item);
  }
  const search = el("input");
  search.type = "search";
  search.value = state.query;
  search.placeholder = "Search references";
  search.setAttribute("aria-label", "Search references");
  search.addEventListener("input", () => { state.query = search.value; renderGallery(true); });
  tools.append(filters, search);
  left.append(tools);
  if (state.pack.h3) left.append(el("p", "caption", state.pack.bundle
    ? "H3 slots shown for the full set. Shot filtering can renumber media slots."
    : "H3 slots shown within this asset. The workflow assigns final slots and roles."));
  gallery = el("div");
  detail = el("aside", "panel detail");
  detail.setAttribute("aria-label", "Selected reference details");
  left.append(gallery);
  layout.append(left, detail);
  content.append(layout);
  renderGallery(false);
  renderDetail();
}
function renderChainList() {
  chainList.replaceChildren();
  const heading = el("div", "chain-heading");
  heading.append(el("h2", "", "Packs in this chain"));
  const all = button("All packs · grouped overview", () => {
    state.group = null;
    renderChainList();
    renderGallery(true);
  });
  all.setAttribute("aria-pressed", String(state.group === null));
  heading.append(all);
  chainList.append(heading);
  if (params.get("context") === "chain" && !(state.pack.file instanceof File)) {
    chainList.append(el("p", "caption", "Saved file selections are current. Unsaved packs show their last executed result."));
  }
  const list = el("ol", "chain-packs");
  for (const group of state.pack.groups) {
    const item = el("li");
    const control = button(undefined, () => {
      state.group = group.position;
      renderChainList();
      renderGallery(true);
    }, "chain-pack");
    control.setAttribute("aria-pressed", String(state.group === group.position));
    control.append(el("strong", "", group.position + ". " + (named(group.record) ?? "Unnamed pack")));
    const description = el("span", "muted");
    description.textContent = [group.record.alias ? "<" + group.record.alias + ">" : group.role,
      group.entries.length + (group.entries.length === 1 ? " reference" : " references"), group.record.source_file].filter(Boolean).join(" · ");
    control.append(description);
    if (group.position === state.added) control.append(chip("Added here"));
    item.append(control);
    list.append(item);
  }
  chainList.append(list);
}
function matches(entry) {
  if (state.group !== null && entry.group.position !== state.group) return false;
  if (state.filter !== "all" && entry.kind !== state.filter) return false;
  const query = state.query.trim().toLowerCase();
  if (!query) return true;
  return [label(entry), entry.slot, kind(entry), entry.group.role, named(entry.group.record), entry.record.description, entry.group.record.description,
    display(entry.record.tags), display(entry.group.record.tags), entry.group.record.alias, entry.group.record.source_file,
    entry.record.address, entry.group.subject && "<Subject " + entry.group.subject + ">"]
    .some(value => typeof value === "string" && value.toLowerCase().includes(query));
}
function renderGallery(sync) {
  const pack = state.pack;
  observer?.disconnect();
  gallery.replaceChildren();
  const visible = new Set(pack.entries.filter(matches));
  if (sync && !visible.has(state.entry)) {
    state.entry = visible.values().next().value;
    renderDetail();
  }
  const queue = new IntersectionObserver(items => {
    for (const { target, isIntersecting } of items) {
      if (!isIntersecting || !target.isConnected) continue;
      queue.unobserve(target);
      paint(pack, pack.entries[Number(target.dataset.entry) - 1], target, 0, 380);
    }
  }, { rootMargin: "80px" });
  observer = queue;
  if (!visible.size) gallery.append(el("p", "panel section muted", "No references match the current search and filter."));
  for (const group of pack.groups) {
    const items = group.entries.filter(entry => visible.has(entry));
    if (!items.length) continue;
    const block = el("section", "group");
    if (pack.bundle) {
      const heading = el("header", "group-heading");
      heading.append(el("span", "muted", "Group " + group.position), el("h2", "", named(group.record) ?? "Unnamed group"));
      if (group.role) heading.append(chip(group.role));
      if (group.subject && group.record.role !== "subject") heading.append(chip("<Subject " + group.subject + ">"));
      if (group.position === state.added) heading.append(chip("Added here"));
      block.append(heading);
    }
    const cards = el("div", "cards");
    for (const entry of items) {
      const card = button(undefined, () => select(entry), "card");
      card.dataset.entry = entry.position;
      card.setAttribute("aria-pressed", String(state.entry === entry));
      const thumb = el("span", "thumb");
      thumb.dataset.entry = entry.position;
      thumb.setAttribute("aria-hidden", "true");
      if (entry.vision) {
        thumb.append(el("span", "muted", "Reading preview…"));
        queue.observe(thumb);
      } else if (entry.kind === "audio") thumb.append(el("span", "guide-icon audio-mark"));
      else thumb.append(el("span", "muted", "Preview unavailable"));
      const copy = el("span", "card-copy");
      const info = el("span", "muted card-info");
      info.append(el("span", "", "Entry " + entry.position), entry.slot ? chip(entry.slot) : el("span", "", kind(entry)));
      copy.append(el("strong", "", label(entry)), info);
      card.append(thumb, copy);
      cards.append(card);
    }
    block.append(cards);
    gallery.append(block);
  }
}
function select(entry) {
  state.entry = entry;
  for (const card of gallery.querySelectorAll(".card")) card.setAttribute("aria-pressed", String(Number(card.dataset.entry) === entry.position));
  renderDetail();
  const box = detail.getBoundingClientRect();
  if (box.top < 0 || box.top > innerHeight - 125) detail.scrollIntoView({ block: "start" });
}
async function paint(pack, entry, holder, index, maxSide) {
  const request = (holder.previewRequest ?? 0) + 1;
  holder.previewRequest = request;
  try {
    const output = await frame(pack, entry, index, maxSide);
    if (!holder.isConnected || pack !== state.pack || holder.previewRequest !== request) return false;
    const canvas = el("canvas");
    canvas.width = output.width;
    canvas.height = output.height;
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", label(entry) + " cached preview");
    canvas.getContext("2d").putImageData(new ImageData(output.rgba, output.width, output.height), 0, 0);
    holder.replaceChildren(canvas);
    if (output.clipped) {
      const message = "Cached frame " + (index + 1) + " has RGB values outside [0, 1]. Preview colors were clipped.";
      report(pack, entry, "Malformed", "vision_key", message);
      if (holder.classList.contains("preview")) holder.append(el("p", "notice", message));
    }
    return true;
  } catch (error) {
    if (!holder.isConnected || pack !== state.pack || holder.previewRequest !== request) return false;
    holder.replaceChildren(el("p", "muted", error.message));
    if (entry.vision) report(pack, entry, "Malformed", "vision_key", error.message);
    return false;
  }
}
function facts(heading, rows) {
  if (!rows.length) return;
  const dl = el("dl");
  for (const [name, value] of rows) {
    const dd = el("dd");
    if (value instanceof Node) dd.append(value);
    else if (Array.isArray(value) && value.every(item => item instanceof Node)) dd.append(...value);
    else dd.textContent = typeof value === "string" ? (value || "Empty") : display(value);
    dl.append(el("dt", "", name), dd);
  }
  detail.append(el("h3", "", heading), dl);
}
function storedRows(record, definitions) {
  return definitions.filter(([key]) => record?.[key] !== undefined && record[key] !== null).map(([key, name, unit]) => {
    const value = record[key];
    return [name, key === "tags" && Array.isArray(value) && value.every(tag => typeof tag === "string") && value.length
      ? value.map(chip) : unit && Number.isFinite(value) ? number.format(value) + unit : value];
  });
}
function renderDetail() {
  revoke();
  detail.replaceChildren();
  const { pack, entry } = state;
  if (!entry) { detail.append(el("p", "muted", "Select a reference to inspect its details.")); return; }
  const record = entry.record;
  const group = entry.group;
  detail.append(el("p", "muted", kind(entry) + " · Entry " + entry.position + (pack.bundle ? " · Group " + group.position + ", item " + entry.inGroup : "")),
    el("h2", "", label(entry)));
  if (entry.kind === "image" || entry.kind === "video") visual(pack, entry);
  if (entry.kind === "audio") audioDetails(pack, entry);
  const addresses = [];
  if (entry.slot) addresses.push(["H3 media slot", chip(entry.slot)]);
  if (group.role) addresses.push(["Saved role", chip(group.role)]);
  else if (!pack.bundle) addresses.push(["Saved role", "Assigned in the workflow"]);
  if (group.subject) addresses.push([group.legacy ? "Legacy Subject ID" : "Subject ID", chip("<Subject " + group.subject + ">")]);
  if (group.record.alias) addresses.push(["Workflow alias", chip("<" + group.record.alias + ">")]);
  addresses.push(...storedRows(record, [["address", "Stored address"], ["addressing", "Stored addressing"], ["role", "Entry role"]]));
  if (!pack.bundle) addresses.push(...storedRows(pack.manifest, [["address", "Pack address"], ["addressing", "Pack addressing"]]));
  facts("Addressing", addresses);
  const scopes = [["Entry", record], ...(pack.bundle ? [["Group", group.record], ["Set", pack.manifest.references], ["Manifest", pack.manifest]] : [["Pack", pack.manifest]])];
  facts("Reference metadata", scopes.flatMap(([scope, data]) => storedRows(data, [
    ["label", "label"], ["tags", "tags"], ["description", "description"], ["source_file", "source file"],
    ["target", "target"], ["source_target", "source target"], ["encoder_class", "encoder"],
  ].map(([key, name]) => [key, scope + " " + name]))));
  const tokens = scopes.flatMap(([scope, data]) => tokenFields(data).map(([key, value]) => [scope + " · " + key, value]));
  facts("Token metadata", tokens.length ? tokens : [["Saved values", "None stored"]]);
  facts("Referenced tensors", Object.entries(entry.tensors).map(([key, tensor]) => [
    key.replace(/_key$/, "").replaceAll("_", " "), (tensor.dtype ?? "Unknown type") + " · " + (tensor.shape?.join(" × ") ?? "Invalid shape"),
  ]));
  if (pack.issues.some(issue => issue.field === entry.path || issue.field.startsWith(entry.path + "."))) detail.append(el("p", "notice", "See Diagnostics for issues with this reference."));
}
function visual(pack, entry) {
  const preview = el("div", "preview muted", "Reading cached pixels…");
  detail.append(preview);
  paint(pack, entry, preview, 0, 1200);
  const rows = [];
  let timer, playing = false, disposed = false, index = 0, player, controls, play;
  function pause() {
    playing = false;
    clearTimeout(timer);
    if (play) play.textContent = "Play cached frames";
  }
  stopVideo = () => { disposed = true; pause(); player?.pause(); };
  const decoded = pack.file.videos?.[entry.position];
  if (entry.kind === "video") {
    detail.append(el("p", "caption", decoded
      ? `Decoded video available: ${decoded.frames} frames at ${number.format(decoded.fps)} fps. The player uses the Inspect node's VAE reconstruction.`
      : "Cached frames are sampled previews. For full video playback, run the Inspect node with the matching visual VAE and open its Viewer."));
    if (decoded) {
      const load = button("Play decoded video", async () => {
        pause();
        if (player && preview.contains(player)) {
          player.pause();
          if (controls) controls.hidden = false;
          await paint(pack, entry, preview, index, 1200);
          load.textContent = "Play decoded video";
          return;
        }
        load.disabled = true;
        load.textContent = "Preparing video…";
        try {
          if (!player) {
            const blob = await pack.file.video(entry.position);
            if (disposed || !preview.isConnected || pack !== state.pack) return;
            videoUrl = URL.createObjectURL(blob);
            player = el("video");
            player.controls = true;
            player.loop = true;
            player.muted = true;
            player.playsInline = true;
            player.setAttribute("aria-label", "VAE decoded video preview");
            player.src = videoUrl;
            player.addEventListener("error", () => {
              if (!disposed) detail.append(el("p", "notice", "The browser could not play this video preview."));
            }, { once: true });
          }
          // Invalidate any cached-frame read still in flight before attaching the player.
          preview.previewRequest++;
          preview.replaceChildren(player);
          if (controls) controls.hidden = true;
          load.textContent = "Show cached frames";
          await player.play().catch(() => {});
        } catch (error) {
          if (!disposed) detail.append(el("p", "notice", error.message));
          load.textContent = "Play decoded video";
        } finally {
          load.disabled = false;
        }
      });
      detail.append(load);
      rows.push(["Decoded frames", decoded.frames], ["Decoded frame rate", number.format(decoded.fps) + " fps"]);
    }
  }
  if (entry.vision) {
    const [n, h, w] = entry.vision.shape;
    rows.push(["Cached dimensions", w + " × " + h + " px"]);
    if (entry.kind === "video") rows.push(["Cached frames", n]);
    if (n > 1) {
      controls = el("div", "frame-range muted");
      const range = el("input");
      range.type = "range";
      range.min = "0";
      range.max = String(n - 1);
      range.value = "0";
      range.setAttribute("aria-label", "Cached preview frame");
      const counter = el("span");
      const times = frameTimes(entry.record, n);
      const duration = entry.record.frame_count / entry.record.fps;
      function update(selected) {
        range.value = String(selected);
        counter.textContent = (selected + 1) + " / " + n + " · " + number.format(times[selected]) + " s";
        range.setAttribute("aria-valuetext", counter.textContent);
      }
      update(0);
      async function advance() {
        if (!playing || disposed || !controls.isConnected) return;
        index = (index + 1) % n;
        update(index);
        if (!await paint(pack, entry, preview, index, 1200)) { pause(); return; }
        if (playing && !disposed) timer = setTimeout(advance, frameDelay(times, index, duration) * 1000);
      }
      if (entry.kind === "video") {
        play = button("Play cached frames", () => {
          if (playing) { pause(); return; }
          playing = true;
          play.textContent = "Pause";
          timer = setTimeout(advance, frameDelay(times, index, duration) * 1000);
        });
        controls.append(play);
      }
      range.addEventListener("input", () => {
        pause();
        index = Number(range.value);
        update(index);
        timer = setTimeout(() => {
          if (!controls.isConnected) return;
          paint(pack, entry, preview, index, 1200);
        }, 75);
      });
      controls.append(el("span", "", "Frame"), range, counter);
      detail.append(controls);
    }
  }
  rows.push(...storedRows(entry.record, [["fps", "Encoded frame rate", " fps"], ["frame_count", "Encoded frames"],
    ["source_frame_count", "Source frames"], ["original_resampled_frames", "Resampled frames"], ["frame_policy", "Alignment policy"]]));
  facts("Visual metadata", rows);
}
function audioDetails(pack, entry) {
  const pane = el("div", "audio-panel");
  const hasLatent = Boolean(entry.tensors.audio_latent_key);
  pane.append(el("strong", "", entry.wave ? "Embedded PCM audio" : hasLatent ? "VAE audio latent" : "Audio playback unavailable"));
  if (entry.wave) {
    const load = button("Load audio player", async () => {
      load.disabled = true;
      load.textContent = "Preparing audio…";
      try {
        const result = await audio(pack, entry);
        if (!pane.isConnected || pack !== state.pack) return;
        audioUrl = URL.createObjectURL(result.blob);
        const player = el("audio");
        player.controls = true;
        player.setAttribute("aria-label", "Reference audio playback");
        player.addEventListener("error", () => flag("Unsupported", "The browser could not play this PCM preview."), { once: true });
        player.src = audioUrl;
        load.replaceWith(player);
        if (result.clipped) flag("Malformed", "Samples outside [-1, 1] were clipped for playback.");
      } catch (error) {
        if (!pane.isConnected) return;
        load.remove();
        flag("Malformed", error.message);
      }
    });
    pane.append(load);
  } else {
    const hasWave = ["waveform_key", "audio_waveform_key"].some(key => Object.hasOwn(entry.record, key));
    pane.append(el("p", "muted", hasWave ? "The stored waveform could not be played. See Diagnostics for details." :
      hasLatent ? "Playback requires decoding with the matching audio VAE in ComfyUI." : "No playable waveform or audio latent is available."));
  }
  function flag(type, message) {
    pane.append(el("p", "notice", message));
    report(pack, entry, type, "waveform", message);
  }
  detail.append(pane);
  const details = storedRows(entry.record, [["duration_seconds", "Source duration", " s"], ["source_sample_rate", "Source sample rate", " Hz"],
    ["vae_sample_rate", "VAE sample rate", " Hz"], ["sample_rate", "Stored sample rate", " Hz"], ["channels", "Saved channels"], ["ref_audio_t", "Audio latent time steps"]]);
  if (entry.wave) details.push(["PCM channels", entry.wave.shape[1]], ["PCM duration", number.format(entry.wave.shape[2] / entry.record.sample_rate) + " s"]);
  facts("Audio metadata", details);
}
function inventory() {
  const section = el("section", "panel section");
  section.append(el("h2", "", "Tensor inventory"), el("p", "caption", "Byte ranges are relative to the safetensors data section. Latent values are left encoded."));
  const table = el("table");
  const head = el("thead");
  const header = el("tr");
  for (const text of ["Tensor", "Type", "Shape", "Bytes", "Byte range", "Descriptor"]) {
    const cell = el("th", "", text);
    cell.scope = "col";
    header.append(cell);
  }
  head.append(header);
  const body = el("tbody");
  for (const tensor of state.pack.tensors.values()) {
    const row = el("tr");
    for (const value of [tensor.name, tensor.dtype ?? "—", tensor.shape?.join(" × ") || (tensor.shape ? "Scalar" : "—"),
      size(tensor.end - tensor.start), tensor.start === undefined ? "—" : tensor.start + "–" + tensor.end, tensor.valid ? "Valid" : "See Diagnostics"]) row.append(el("td", "", value));
    body.append(row);
  }
  table.append(head, body);
  section.append(body.children.length ? table : el("p", "muted", "No tensors in this file."));
  content.append(section);
}
function disclose(title, value, open = false) {
  const details = el("details", "panel section");
  details.open = open;
  details.append(el("summary", "", title));
  function show() {
    if (details.open && !details.querySelector("pre")) details.append(el("pre", "", display(value)));
  }
  details.addEventListener("toggle", show);
  show();
  return details;
}
function metadata() {
  const pack = state.pack;
  content.append(disclose("RefPack manifest", pack.manifest, true));
  if (Object.keys(pack.extra).length) content.append(disclose("Additional safetensors metadata", pack.extra));
  content.append(disclose("Tensor descriptors", Object.fromEntries([...pack.tensors].map(([key, value]) => [key, value.record]))));
}
function diagnostics() {
  const section = el("section", "panel section");
  section.append(el("h2", "", "Diagnostics"));
  const { issues } = state.pack;
  if (!issues.length) section.append(el("p", "muted", "No issues found in the header, manifest, or media inspected so far."));
  for (const issue of issues) {
    const row = el("div", "issue");
    const message = el("div");
    message.append(el("code", "", issue.field), el("p", "muted", issue.message));
    row.append(el("strong", issue.type === "Malformed" ? "bad" : "", issue.type), message);
    section.append(row);
  }
  content.append(section);
}
byId("example").addEventListener("click", () => open(example()));
byId("welcome").querySelector("[data-open]").addEventListener("click", () => input.click());
input.addEventListener("change", () => {
  const [file] = input.files;
  input.value = "";
  open(file);
});
for (const tab of tabs) tab.addEventListener("click", () => {
  if (state.view !== tab.dataset.view) { state.view = tab.dataset.view; render(); }
});
window.addEventListener("dragover", event => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
  document.body.classList.add("dragging");
});
window.addEventListener("dragleave", event => { if (!event.relatedTarget) document.body.classList.remove("dragging"); });
window.addEventListener("drop", event => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  document.body.classList.remove("dragging");
  if (event.dataTransfer.files.length === 1) open(event.dataTransfer.files[0]);
  else setError("Drop one RefPack file at a time.");
});
window.addEventListener("message", event => {
  if (event.origin === location.origin && event.source === parent && event.data?.type === "refpacks-open-file" && event.data.file instanceof File) open(event.data.file);
});
try {
  const file = await nodeFile(location.search);
  if (file) await open(file);
} catch (error) {
  setError(error.message);
}
