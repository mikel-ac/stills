import { firebaseConfig } from './config.js';

const DEFAULT_TAGS = ['Montaje','Textura','Color','Música','Sonido','Grafismo','Motion graphics','Experimental','Corporativo']
  .map((name, i) => ({ id: 't' + i, name }));
const state = { refs: [], tags: DEFAULT_TAGS, projects: [], project: null, active: new Set(), query: '' };
let store, editor = null;

const $ = s => document.querySelector(s);
const sheet = $('#sheet');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter(x => x !== null && x !== undefined && x !== false));
  return el;
}
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2400);
}

/* ---------- enlaces ---------- */
const findUrl = text => (String(text || '').match(/https?:\/\/[^\s<>"']+/) || [''])[0];
function cleanUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    ['igsh','igshid','utm_source','utm_medium','utm_campaign','si','feature','ref_src'].forEach(p => u.searchParams.delete(p));
    if (/(^|\.)(x|twitter)\.com$/.test(u.hostname)) { u.searchParams.delete('s'); u.searchParams.delete('t'); }
    return u.href;
  } catch { return ''; }
}
// El reproductor de Instagram añade perfil, "me gusta" y a veces sale en blanco: con capturas propias, sobra.
const showsEmbed = (info, r) => info.embed && !(info.source === 'Instagram' && r.shots.length);
function analyse(url) {
  const out = { source: '', thumb: '', embed: '', height: 0 };
  if (!url) return { ...out, source: 'Captura' };
  const u = new URL(url), host = u.hostname.replace(/^(www|m)\./, '');
  let m;
  out.source = host;
  if (/youtube\.com$|youtu\.be$/.test(host)) {
    out.source = 'YouTube';
    const id = host === 'youtu.be' ? u.pathname.slice(1) : u.searchParams.get('v') || (u.pathname.match(/\/(shorts|embed|live)\/([\w-]+)/) || [])[2];
    if (id && /^[\w-]{6,}$/.test(id)) {
      out.thumb = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
      out.embed = `https://www.youtube-nocookie.com/embed/${id}`; out.height = 320;
    }
  } else if (host.endsWith('vimeo.com')) {
    out.source = 'Vimeo';
    if ((m = u.pathname.match(/^\/(\d+)/))) { out.embed = `https://player.vimeo.com/video/${m[1]}`; out.height = 320; }
  } else if (host === 'instagram.com') {
    out.source = 'Instagram';
    if ((m = u.pathname.match(/\/(p|reel|tv)\/([\w-]+)/))) { out.embed = `https://www.instagram.com/${m[1]}/${m[2]}/embed/`; out.height = 620; }
  } else if (host === 'x.com' || host === 'twitter.com') {
    out.source = 'X';
    if ((m = u.pathname.match(/\/status\/(\d+)/))) { out.embed = `https://platform.twitter.com/embed/Tweet.html?id=${m[1]}`; out.height = 520; }
  }
  return out;
}
async function lookup(url) {
  const { source } = analyse(url);
  const api = source === 'YouTube' ? 'https://www.youtube.com/oembed?format=json&url='
            : source === 'Vimeo' ? 'https://vimeo.com/api/oembed.json?url=' : null;
  if (!api) return {};
  try {
    const r = await fetch(api + encodeURIComponent(url));
    if (!r.ok) return {};
    const d = await r.json();
    return { title: d.title || '', thumb: d.thumbnail_url || '' };
  } catch { return {}; }
}

/* ---------- imágenes ---------- */
async function shrink(blob, max, limit) {
  const bmp = await createImageBitmap(blob);
  let size = max, q = .82, out;
  do {
    const k = Math.min(1, size / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    out = c.toDataURL('image/jpeg', q);
    size *= .85; q = Math.max(.6, q - .05);
  } while (out.length > limit && size > 200);
  return out;
}

/* ---------- almacenamiento ---------- */
function localStore() {
  const read = (k, d) => JSON.parse(localStorage.getItem(k) || 'null') ?? d;
  const write = (k, v) => localStorage.setItem(k, JSON.stringify(v));
  const emit = () => { state.refs = read('stills.refs', []); state.tags = read('stills.tags', DEFAULT_TAGS); state.projects = read('stills.projects', []); render(); };
  return {
    start() {
      $('#banner').hidden = false;
      $('#banner').textContent = 'Modo prueba: lo que guardes se queda solo en este navegador hasta conectar Firebase.';
      emit();
    },
    async save(ref, added, removed) {
      removed.forEach(id => localStorage.removeItem('stills.shot.' + id));
      added.forEach(s => write('stills.shot.' + s.id, s.data));
      write('stills.refs', [ref, ...read('stills.refs', []).filter(r => r.id !== ref.id)]); emit();
    },
    async remove(ref) {
      ref.shots.forEach(id => localStorage.removeItem('stills.shot.' + id));
      write('stills.refs', read('stills.refs', []).filter(r => r.id !== ref.id)); emit();
    },
    async shot(id) { return read('stills.shot.' + id, ''); },
    async saveTags(tags) { write('stills.tags', tags); emit(); },
    async saveProjects(list) { write('stills.projects', list); emit(); }
  };
}

async function cloudStore() {
  const base = 'https://www.gstatic.com/firebasejs/11.0.2/';
  const [{ initializeApp }, A, F] = await Promise.all(
    ['firebase-app.js','firebase-auth.js','firebase-firestore.js'].map(f => import(base + f)));
  const app = initializeApp(firebaseConfig);
  const auth = A.getAuth(app);
  const db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
  let user = null, stop = [];
  const path = (...p) => F.doc(db, 'users', user.uid, ...p);
  const send = promise => { promise.catch(e => { console.error(e); toast('No se ha podido sincronizar'); }); };
  const login = () => A.signInWithPopup(auth, new A.GoogleAuthProvider()).catch(() => toast('No se ha podido iniciar sesión'));

  return {
    start(onReady) {
      A.onAuthStateChanged(auth, u => {
        user = u; stop.forEach(f => f()); stop = [];
        const b = $('#banner');
        b.hidden = !!u;
        if (!u) {
          b.replaceChildren(h('button', { className: 'primary', onclick: login }, 'Entrar con Google'));
          state.refs = []; state.projects = []; render(); return;
        }
        stop.push(F.onSnapshot(F.query(F.collection(db, 'users', u.uid, 'refs'), F.orderBy('created', 'desc')),
          s => { state.refs = s.docs.map(d => d.data()); render(); },
          () => toast('Sin permiso para leer: revisa las reglas')));
        stop.push(F.onSnapshot(path('meta', 'tags'), s => { state.tags = s.data()?.list || DEFAULT_TAGS; render(); }));
        stop.push(F.onSnapshot(path('meta', 'projects'), s => { state.projects = s.data()?.list || []; render(); }));
        onReady();
      });
    },
    ready: () => !!user,
    async save(ref, added, removed) {
      const batch = F.writeBatch(db);
      batch.set(path('refs', ref.id), ref);
      added.forEach(s => batch.set(path('shots', s.id), { data: s.data }));
      removed.forEach(id => batch.delete(path('shots', id)));
      send(batch.commit());
    },
    async remove(ref) {
      const batch = F.writeBatch(db);
      batch.delete(path('refs', ref.id));
      ref.shots.forEach(id => batch.delete(path('shots', id)));
      send(batch.commit());
    },
    async shot(id) { return (await F.getDoc(path('shots', id))).data()?.data || ''; },
    async saveTags(list) { state.tags = list; render(); send(F.setDoc(path('meta', 'tags'), { list })); },
    async saveProjects(list) { state.projects = list; render(); send(F.setDoc(path('meta', 'projects'), { list })); }
  };
}

/* ---------- galería ---------- */
function fadeFilters() {
  const n = $('#filters');
  n.classList.toggle('more', n.scrollLeft + n.clientWidth < n.scrollWidth - 2);
  n.classList.toggle('less', n.scrollLeft > 2);
}
$('#filters').addEventListener('scroll', fadeFilters, { passive: true });
window.addEventListener('resize', fadeFilters);
// Con ratón, la rueda desplaza la fila de etiquetas en horizontal.
$('#filters').addEventListener('wheel', e => {
  const n = e.currentTarget;
  if (n.scrollWidth <= n.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  e.preventDefault(); n.scrollLeft += e.deltaY;
}, { passive: false });
const tagName = id => state.tags.find(t => t.id === id)?.name;
const namesOf = ref => ref.tags.map(tagName).filter(Boolean);
const projectsOf = ref => (ref.projects || []).map(id => state.projects.find(p => p.id === id)?.name).filter(Boolean);
const inProject = () => state.project ? state.refs.filter(r => r.projects?.includes(state.project)) : state.refs;
const norm = s => String(s || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

function visible() {
  const words = norm(state.query).split(/\s+/).filter(Boolean);
  return inProject().filter(r => {
    for (const id of state.active) {
      if (id === 'none' ? namesOf(r).length : !r.tags.includes(id)) return false;
    }
    const hay = norm([r.title, r.note, r.url, r.source, ...namesOf(r), ...projectsOf(r)].join(' '));
    return words.every(w => hay.includes(w));
  });
}

function render() {
  const valid = new Set(state.tags.map(t => t.id));
  const current = state.projects.find(p => p.id === state.project);
  if (!current) state.project = null;
  $('#crumb').hidden = !current;
  $('#crumb').replaceChildren(...(current ? [h('span', {}, current.name),
    h('button', { 'aria-label': 'Salir del proyecto', title: 'Ver todo el archivo', onclick: () => openProject(null) }, '×')] : []));
  const pool = inProject();
  const loose = pool.filter(r => !namesOf(r).length).length;
  if (!loose) state.active.delete('none');
  [...state.active].forEach(id => id !== 'none' && !valid.has(id) && state.active.delete(id));
  const filter = (id, label, n) => h('button', {
    'aria-pressed': String(id ? state.active.has(id) : !state.active.size),
    onclick: () => {
      if (!id) state.active.clear();
      else if (id === 'none') state.active = new Set(state.active.has('none') ? [] : ['none']);
      else { state.active.delete('none'); state.active.has(id) ? state.active.delete(id) : state.active.add(id); }
      render();
    }
  }, label, n ? h('small', {}, String(n)) : null);
  const scrolled = $('#filters').scrollLeft;
  $('#filters').replaceChildren(
    filter(null, 'Todo', pool.length),
    ...state.tags.map(t => filter(t.id, t.name, pool.filter(r => r.tags.includes(t.id)).length)),
    ...(loose ? [filter('none', 'Sin etiquetar', loose)] : []));
  $('#filters').scrollLeft = scrolled;
  fadeFilters();

  const list = visible();
  if (list.length) return layout(list);
  $('#grid').replaceChildren(...([h('div', { className: 'empty' },
    h('h2', {}, pool.length ? 'Nada con ese filtro' : current ? 'Proyecto sin referencias' : 'El archivo está vacío'),
    h('p', {}, pool.length ? 'Quita alguna etiqueta o cambia la búsqueda.'
      : current ? 'Crea una con el botón +, o abre una referencia del archivo, pulsa Editar y marca este proyecto.'
      : 'Comparte algo desde el móvil, o pega aquí un enlace o una captura.'))]));
}

/* Columnas que se rellenan de izquierda a derecha: cada ficha va a la columna más corta. */
const ratios = new Map();
let columns = 0, pending;
function columnCount() {
  if (matchMedia('(max-width: 640px)').matches) return 2;
  const style = getComputedStyle($('#grid'));
  const width = $('#grid').clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  return Math.max(2, Math.min(5, Math.floor((width + 18) / 258)));
}
function layout(list) {
  columns = columnCount();
  const cols = Array.from({ length: columns }, () => ({ el: h('div', { className: 'col' }), height: 0 }));
  for (const r of list) {
    const target = cols.reduce((a, b) => b.height < a.height - .05 ? b : a);
    const src = r.cover || r.thumb;
    target.el.append(card(r));
    target.height += (src ? ratios.get(src) ?? .75 : .75) + (src ? .22 : .1);
  }
  $('#grid').replaceChildren(...cols.map(c => c.el));
}
function measured(img, src) {
  if (ratios.has(src) || !img.naturalWidth) return;
  // Las miniaturas de YouTube traen franjas negras: se recortan a 16:9.
  ratios.set(src, src.includes('ytimg.com') ? 9 / 16 : img.naturalHeight / img.naturalWidth);
  clearTimeout(pending); pending = setTimeout(render, 60);
}
window.addEventListener('resize', () => { if (columns && columnCount() !== columns) render(); });

function card(r) {
  const img = r.cover || r.thumb;
  const label = r.title || r.note || r.source;
  return h('button', { className: 'item', onclick: () => openRef(r) },
    img ? h('img', { src: img, alt: '', className: img.includes('ytimg.com') ? 'yt' : '', onload: e => measured(e.target, img) }) : h('div', { className: 'blank' }, label),
    img ? h('b', {}, label) : null,
    h('em', {}, [r.source, ...namesOf(r)].join(' · ')));
}

/* ---------- ficha ---------- */
function show(...content) {
  sheet.className = '';
  sheet.replaceChildren(h('div', { className: 'pad' }, ...content));
  if (!sheet.open) sheet.showModal();
}
function close() { sheet.close(); }
sheet.addEventListener('close', () => { editor = null; sheet.replaceChildren(); });
sheet.addEventListener('click', e => { if (e.target === sheet && !editor) close(); });

async function openRef(r) {
  if (matchMedia('(min-width: 800px)').matches) return openWide(r);
  const info = analyse(r.url);
  const shots = h('div', { className: 'shots big' });
  show(
    h('h2', {}, r.title || r.source),
    showsEmbed(info, r) ? h('iframe', { src: info.embed, height: info.height, allow: 'encrypted-media; fullscreen; picture-in-picture', loading: 'lazy' }) : null,
    shots,
    r.note ? h('p', { style: 'margin:0;white-space:pre-wrap' }, r.note) : null,
    h('div', { style: 'color:var(--mute)' }, [r.source, ...namesOf(r), ...projectsOf(r), new Date(r.created).toLocaleDateString('es-ES')].join(' · ')),
    h('div', { className: 'row' },
      r.url ? h('button', { className: 'primary', onclick: () => window.open(r.url, '_blank', 'noopener') }, 'Abrir original') : null,
      h('button', { onclick: () => edit(r) }, 'Editar'),
      h('button', { className: 'quiet end', onclick: close }, 'Cerrar')));
  for (const [i, id] of r.shots.entries()) {
    const data = await store.shot(id);
    if (data) shots.append(h('figure', {}, h('img', { src: data, alt: 'Captura ' + (i + 1), title: 'Clic para descargar',
      onclick: () => h('a', { href: data, download: `stills-${r.id}-${i + 1}.jpg` }).click() })));
  }
}

/* Ficha en pantalla grande: acciones arriba y el material ocupando todo el espacio, sin scroll. */
async function openWide(r) {
  const info = analyse(r.url);
  const stage = h('div', { className: 'stage' });
  const strip = h('div', { className: 'strip' });
  let watcher;

  const embedView = () => {
    const frame = h('iframe', { src: info.embed, allow: 'encrypted-media; fullscreen; picture-in-picture' });
    const video = info.source === 'YouTube' || info.source === 'Vimeo';
    // El reproductor toma la forma del vídeo, sin bandas alrededor.
    const [w, hgt] = video ? (r.url.includes('/shorts/') ? [9, 16] : [16, 9]) : info.source === 'X' ? [550, 620] : [420, 700];
    watcher = new ResizeObserver(() => {
      const k = Math.min(stage.clientWidth / w, stage.clientHeight / hgt);
      if (video) Object.assign(frame.style, { width: w * k + 'px', height: hgt * k + 'px' });
      else Object.assign(frame.style, { width: w + 'px', height: hgt + 'px', transform: `scale(${Math.min(1, k)})` });
    });
    watcher.observe(stage);
    return frame;
  };
  const pick = (button, view) => {
    watcher?.disconnect();
    stage.replaceChildren(view());
    [...strip.children].forEach(b => b.setAttribute('aria-pressed', String(b === button)));
  };
  const add = (label, view, src) => {
    const b = h('button', { 'aria-label': label, onclick: () => pick(b, view) },
      src ? h('img', { src, alt: '' }) : 'Vídeo');
    strip.append(b);
    strip.hidden = strip.children.length < 2;
    if (strip.children.length === 1) pick(b, view);
  };

  show(
    h('div', { className: 'top' },
      h('div', { className: 'who' },
        h('h2', {}, r.title || r.source),
        h('div', {}, [r.source, ...namesOf(r), ...projectsOf(r), new Date(r.created).toLocaleDateString('es-ES')].join(' · '))),
      r.url ? h('button', { className: 'primary', onclick: () => window.open(r.url, '_blank', 'noopener') }, 'Abrir original') : null,
      h('button', { onclick: () => edit(r) }, 'Editar'),
      h('button', { className: 'quiet x', 'aria-label': 'Cerrar', title: 'Cerrar (Esc)', onclick: close }, '×')),
    stage, strip);
  if (r.note) sheet.querySelector('.who').append(h('p', { className: 'note' }, r.note));
  sheet.className = 'wide';
  strip.hidden = true;
  if (showsEmbed(info, r)) add('Original', embedView);
  for (const [i, id] of r.shots.entries()) {
    const data = await store.shot(id);
    if (!stage.isConnected) return;
    if (data) add('Captura ' + (i + 1), () => h('img', { src: data, alt: 'Captura ' + (i + 1) }), data);
  }
  if (!strip.children.length) stage.replaceChildren(h('p', { className: 'none' }, 'Sin captura todavía'));
  // Flechas para pasar de una captura a otra; un clic fuera de la imagen cierra.
  stage.addEventListener('click', e => e.target === stage && close());
  sheet.onkeydown = e => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key], all = [...strip.children];
    if (!step || !stage.isConnected || all.length < 2) return;
    const i = all.findIndex(b => b.getAttribute('aria-pressed') === 'true');
    all[(i + step + all.length) % all.length].click();
  };
}

/* ---------- guardar y editar ---------- */
function edit(ref, draft = {}) {
  const d = ref || { id: uid(), created: Date.now(), url: '', title: '', note: '', tags: [], shots: [], cover: '', thumb: '', projects: state.project ? [state.project] : [], ...draft };
  const me = editor = { ref: d, tags: new Set(d.tags), projects: new Set(d.projects), kept: [...d.shots], removed: [], added: [], closeAfter: !!draft.closeAfter };
  const url = h('input', { type: 'url', placeholder: 'Enlace', value: d.url });
  const title = h('input', { placeholder: 'Título (opcional)', value: d.title });
  const note = h('textarea', { rows: 2, placeholder: 'Nota: qué te interesa de esto', value: d.note });
  const chips = h('div', { className: 'chips' });
  const shots = h('div', { className: 'shots' });
  const file = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true,
    onchange: () => { me.addImages([...file.files]); file.value = ''; } });

  const drawChips = () => chips.replaceChildren(...state.tags.map(t => h('button', {
    type: 'button', 'aria-pressed': String(me.tags.has(t.id)),
    onclick: () => { me.tags.has(t.id) ? me.tags.delete(t.id) : me.tags.add(t.id); drawChips(); }
  }, t.name)));

  const projects = h('div', { className: 'chips' });
  const fresh = h('input', { placeholder: 'Nombre del proyecto y Enter', hidden: true });
  const drawProjects = () => projects.replaceChildren(
    ...state.projects.filter(p => !p.archived || me.projects.has(p.id)).map(p => h('button', {
      type: 'button', 'aria-pressed': String(me.projects.has(p.id)),
      onclick: () => { me.projects.has(p.id) ? me.projects.delete(p.id) : me.projects.add(p.id); drawProjects(); }
    }, p.name)),
    h('button', { type: 'button', className: 'quiet', onclick: () => { fresh.hidden = false; fresh.focus(); } }, '+ Nuevo'));
  const createProject = async () => {
    const name = fresh.value.trim();
    fresh.value = ''; fresh.hidden = true;
    if (!name) return;
    const p = { id: uid(), name };
    me.projects.add(p.id);
    await store.saveProjects([...state.projects, p]);
    drawProjects();
  };
  fresh.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); createProject(); } });
  fresh.addEventListener('blur', createProject);

  const figure = (src, drop) => {
    const f = h('figure', {}, h('img', { src, alt: 'Captura' }),
      h('button', { type: 'button', 'aria-label': 'Quitar captura', onclick: () => { drop(); f.remove(); } }, '×'));
    shots.append(f);
  };
  me.kept.forEach(async id => {
    const data = await store.shot(id);
    figure(data, () => { me.kept = me.kept.filter(x => x !== id); me.removed.push(id); });
  });

  me.addImages = async blobs => {
    for (const b of blobs.filter(b => b.type.startsWith('image/'))) {
      try {
        const shot = { id: uid(), data: await shrink(b, 1600, 450000) };
        me.added.push(shot);
        figure(shot.data, () => { me.added = me.added.filter(x => x !== shot); });
      } catch { toast('No he podido leer esa imagen'); }
    }
  };
  me.setUrl = async value => {
    url.value = cleanUrl(value);
    if (url.value && !title.value) {
      const found = await lookup(url.value);
      if (found.title && !title.value) title.value = found.title;
    }
  };
  url.addEventListener('change', () => me.setUrl(url.value));

  me.save = async () => {
    if (me.saving) return;
    const link = cleanUrl(url.value);
    if (!link && !me.kept.length && !me.added.length) return toast('Añade un enlace o una captura');
    me.saving = true;
    try {
      const ids = [...me.kept, ...me.added.map(s => s.id)];
      let cover = '';
      if (ids.length) {
        if (ids[0] === d.shots[0] && d.cover) cover = d.cover;
        else {
          const data = me.added.find(s => s.id === ids[0])?.data || await store.shot(ids[0]);
          cover = await shrink(await (await fetch(data)).blob(), 560, 60000);
        }
      }
      const info = analyse(link);
      let thumb = info.thumb;
      if (!thumb && info.source === 'Vimeo') thumb = (await lookup(link)).thumb || '';
      await store.save({ id: d.id, created: d.created, url: link, title: title.value.trim(), note: note.value.trim(),
        tags: [...me.tags], projects: [...me.projects], shots: ids, cover, thumb, source: info.source }, me.added, me.removed);
      const closeAfter = me.closeAfter;
      close(); toast('Guardado');
      if (closeAfter) setTimeout(() => window.close(), 900);
    } catch (e) {
      console.error(e); me.saving = false;
      toast(e.name === 'QuotaExceededError' ? 'El modo prueba está lleno' : 'No se ha podido guardar');
    }
  };

  drawChips();
  drawProjects();
  show(
    h('h2', {}, ref ? 'Editar' : 'Nueva referencia'),
    url, chips,
    h('div', { className: 'label' }, 'Proyecto (opcional)'), projects, fresh,
    shots,
    h('button', { type: 'button', className: 'drop', onclick: () => file.click(),
      ondragover: e => e.preventDefault() }, 'Añadir captura (o pegar y arrastrar)'),
    file, title, note,
    h('div', { className: 'row' },
      h('button', { className: 'primary', onclick: () => me.save() }, 'Guardar'),
      h('button', { className: 'quiet', onclick: close }, 'Cancelar'),
      ref ? h('button', { className: 'danger end', onclick: async () => {
        if (confirm('¿Borrar esta referencia y sus capturas?')) { await store.remove(ref); close(); }
      } }, 'Borrar') : null));
  if (d.url) me.setUrl(d.url);
  return me;
}

/* ---------- listas editables (etiquetas y proyectos) ---------- */
const icon = path => {
  const span = h('span', { className: 'ico' });
  span.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
  return span;
};
const GRIP = '<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01"/>';
const CROSS = '<path d="M7 7l10 10M17 7L7 17"/>';

/* Fila: tirador para arrastrar, nombre editable, nº de referencias, extras y borrar. */
function editRow({ id, name, count, extra, onRename, onDelete, onOrder }) {
  const grip = h('button', { className: 'grip', type: 'button', 'aria-label': `Mover ${name}. Arrastra o usa las flechas`, title: 'Arrastra para reordenar' }, icon(GRIP));
  const row = h('li', { 'data-id': id }, grip,
    h('input', { value: name, 'aria-label': 'Nombre', enterKeyHint: 'done',
      onchange: e => { const v = e.target.value.trim(); if (v) onRename(v); else e.target.value = name; },
      onkeydown: e => e.key === 'Enter' && e.target.blur() }),
    h('small', {}, count ? String(count) : ''),
    extra || null,
    h('button', { className: 'del', type: 'button', 'aria-label': 'Borrar ' + name, title: 'Borrar', onclick: () => onDelete(row) }, icon(CROSS)));
  const order = () => onOrder([...row.parentNode.children].map(li => li.dataset.id));

  grip.addEventListener('pointerdown', e => {
    if (e.button) return;
    e.preventDefault();
    const list = row.parentNode, before = [...list.children].map(li => li.dataset.id).join();
    let y = e.clientY, frame;
    row.classList.add('drag');
    const place = () => {
      const others = [...list.children].filter(li => li !== row);
      const next = others.find(li => { const r = li.getBoundingClientRect(); return y < r.top + r.height / 2; });
      if (next ? row.nextElementSibling !== next : list.lastElementChild !== row) {
        // Se mueven las demás filas, así la arrastrada no pierde el puntero.
        others.forEach((li, i) => { if (next ? i < others.indexOf(next) : true) list.insertBefore(li, row); else list.append(li); });
      }
    };
    const scroll = () => {
      const box = sheet.getBoundingClientRect();
      const step = y < box.top + 60 ? -7 : y > box.bottom - 60 ? 7 : 0;
      if (step) { sheet.scrollTop += step; place(); }
      frame = requestAnimationFrame(scroll);
    };
    const move = ev => { y = ev.clientY; place(); };
    const end = () => {
      cancelAnimationFrame(frame);
      row.classList.remove('drag');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if ([...list.children].map(li => li.dataset.id).join() !== before) order();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    scroll();
  });
  grip.addEventListener('keydown', e => {
    const sibling = e.key === 'ArrowUp' ? row.previousElementSibling : e.key === 'ArrowDown' ? row.nextElementSibling : null;
    if (!sibling) return;
    e.preventDefault();
    e.key === 'ArrowUp' ? row.parentNode.insertBefore(row, sibling) : row.parentNode.insertBefore(sibling, row);
    grip.focus(); order();
  });
  return row;
}
const sortBy = (list, ids) => ids.map(id => list.find(x => x.id === id)).filter(Boolean);
const addRow = (placeholder, onAdd) => {
  const input = h('input', { placeholder, 'aria-label': placeholder, enterKeyHint: 'done' });
  const go = () => { const name = input.value.trim(); if (name) onAdd(name); };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  return h('div', { className: 'add' }, h('span', { className: 'plus' }, '+'), input, h('button', { type: 'button', onclick: go }, 'Añadir'));
};
const listHead = title => h('div', { className: 'head' },
  h('h2', { tabIndex: -1, autofocus: true }, title),
  h('button', { className: 'primary', onclick: close }, 'Listo'));

function manageTags(focusNew) {
  const save = list => store.saveTags(list);
  const add = addRow('Nueva etiqueta', async name => { await save([...state.tags, { id: uid(), name }]); manageTags(true); });
  show(
    listHead('Etiquetas'),
    h('ul', { className: 'sortable' }, state.tags.map(t => editRow({
      id: t.id, name: t.name, count: state.refs.filter(r => r.tags.includes(t.id)).length,
      onRename: name => save(state.tags.map(x => x.id === t.id ? { ...x, name } : x)),
      onOrder: ids => save(sortBy(state.tags, ids)),
      onDelete: row => {
        if (confirm(`¿Eliminar "${t.name}"? Las referencias se conservan.`)) { save(state.tags.filter(x => x.id !== t.id)); row.remove(); }
      }
    }))),
    add);
  sheet.classList.add('list');
  if (focusNew === true) add.querySelector('input').focus();
}

/* ---------- proyectos ---------- */
const menu = $('#menu');
function openProject(id) {
  state.project = id;
  state.active.clear();
  if (menu.matches(':popover-open')) menu.hidePopover();
  render();
}
function openMenu() {
  const item = (label, count, id) => h('button', { 'aria-current': String(state.project === id), onclick: () => openProject(id) },
    h('span', {}, label), h('small', {}, String(count)));
  const active = state.projects.filter(p => !p.archived);
  menu.replaceChildren(...[
    item('Todo el archivo', state.refs.length, null),
    ...active.map(p => item(p.name, state.refs.filter(r => r.projects?.includes(p.id)).length, p.id)),
    h('hr'),
    h('button', { onclick: () => { menu.hidePopover(); manageProjects(true); } }, '+ Nuevo proyecto'),
    state.projects.length ? h('button', { className: 'soft', onclick: () => { menu.hidePopover(); manageProjects(); } }, 'Gestionar proyectos') : null
  ].filter(Boolean));
  menu.showPopover();
  menu.style.top = menu.style.left = '';
  if (matchMedia('(max-width: 640px)').matches) return; // en el móvil es un panel inferior
  const at = $('#btnProjects').getBoundingClientRect();
  menu.style.top = at.bottom + 6 + 'px';
  menu.style.left = Math.max(12, Math.min(at.left, innerWidth - menu.offsetWidth - 12)) + 'px';
}
function manageProjects(focusNew) {
  const save = list => store.saveProjects(list);
  const patch = (id, change) => save(state.projects.map(p => p.id === id ? { ...p, ...change } : p));
  const row = p => editRow({
    id: p.id, name: p.name, count: state.refs.filter(r => r.projects?.includes(p.id)).length,
    extra: h('button', { className: 'quiet', type: 'button', onclick: async () => {
      if (state.project === p.id) state.project = null;
      await patch(p.id, { archived: !p.archived }); manageProjects();
    } }, p.archived ? 'Recuperar' : 'Archivar'),
    onRename: name => patch(p.id, { name }),
    // Al reordenar una sección, la otra se queda como está.
    onOrder: ids => {
      const moved = sortBy(state.projects, ids);
      let i = 0;
      save(state.projects.map(x => ids.includes(x.id) ? moved[i++] : x));
    },
    onDelete: li => {
      if (confirm(`¿Eliminar el proyecto "${p.name}"? Las referencias se conservan.`)) { save(state.projects.filter(x => x.id !== p.id)); li.remove(); }
    }
  });
  const add = addRow('Nuevo proyecto', async name => {
    const p = { id: uid(), name };
    await save([...state.projects, p]);
    close(); openProject(p.id);
  });
  const old = state.projects.filter(p => p.archived);
  show(
    listHead('Proyectos'),
    h('ul', { className: 'sortable' }, state.projects.filter(p => !p.archived).map(row)),
    add,
    old.length ? h('div', { className: 'label' }, 'Archivados') : null,
    old.length ? h('ul', { className: 'sortable' }, old.map(row)) : null);
  sheet.classList.add('list');
  if (focusNew) add.querySelector('input').focus();
}

/* ---------- entradas: botón, pegar, arrastrar, compartir, extensión ---------- */
const canSave = () => !store.ready || store.ready() || (toast('Entra con Google primero'), false);
function incoming(url, files) {
  if (!canSave()) return;
  const me = editor || edit(null);
  if (url) me.setUrl(url);
  if (files.length) me.addImages(files);
}
$('#btnAdd').onclick = () => canSave() && edit(null);
$('#btnProjects').onclick = e => {
  e.preventDefault();
  if (menu.matches(':popover-open')) menu.hidePopover(); else if (canSave()) openMenu();
};
$('#btnTags').onclick = () => canSave() && manageTags();
$('#btnSearch').onclick = () => {
  const open = $('header').classList.toggle('searching');
  $('#btnSearch').setAttribute('aria-expanded', String(open));
  if (open) $('#search').focus();
  else if (state.query) { $('#search').value = state.query = ''; render(); }
};
$('#search').oninput = e => { state.query = e.target.value; render(); };

document.addEventListener('paste', e => {
  const files = [...e.clipboardData.files];
  const inField = e.target.matches('input,textarea');
  const link = inField ? '' : findUrl(e.clipboardData.getData('text'));
  if (files.length || link) { e.preventDefault(); incoming(link, files); }
});
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => {
  e.preventDefault();
  const files = [...e.dataTransfer.files];
  const link = findUrl(e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text'));
  if (files.length || link) incoming(files.length ? '' : link, files);
});

let pendingCapture = null;
window.addEventListener('message', async e => {
  if (e.source !== window || e.origin !== location.origin || e.data?.type !== 'stills-capture') return;
  if (document.documentElement.dataset.capture) return;
  if (!editor?.closeAfter) { pendingCapture = e.data.image; return; }
  document.documentElement.dataset.capture = 'ok';
  editor.addImages([await (await fetch(e.data.image)).blob()]);
});

let handled = false;
async function handleArrival() {
  if (handled) return;
  handled = true;
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.has('add')) {
    const me = edit(null, { url: cleanUrl(hash.get('url')), title: hash.get('title') || '', closeAfter: true });
    history.replaceState(null, '', location.pathname);
    if (pendingCapture) { document.documentElement.dataset.capture = 'ok'; me.addImages([await (await fetch(pendingCapture)).blob()]); }
    return;
  }
  if (!new URLSearchParams(location.search).has('share')) return;
  const cache = await caches.open('stills-share');
  const meta = await cache.match('share-meta');
  if (!meta) return;
  const s = await meta.json();
  const link = findUrl(s.url) || findUrl(s.text) || findUrl(s.title);
  const files = [];
  for (let i = 0; i < s.files; i++) {
    const res = await cache.match('share-file-' + i);
    if (res) files.push(await res.blob());
  }
  const me = edit(null, { url: cleanUrl(link), title: s.title && !findUrl(s.title) ? s.title : '' });
  me.addImages(files);
  history.replaceState(null, '', location.pathname);
  await caches.delete('stills-share');
}

(async () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
  render();
  try {
    store = firebaseConfig ? await cloudStore() : localStore();
  } catch (e) {
    console.error(e); toast('Sin conexión con Firebase'); return;
  }
  store.start(handleArrival);
  if (!firebaseConfig) handleArrival();
})();
