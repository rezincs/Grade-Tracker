const OCR_CDN = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

function loadScript(src) {
  return new Promise((done, fail) => {
    const tag = document.createElement('script');
    tag.src = src;
    tag.onload = done;
    tag.onerror = () => { tag.remove(); fail(new Error('reader did not load')); };
    document.head.appendChild(tag);
  });
}

async function makeReader() {
  const local = path => new URL('ocr/' + path, location.href).href;
  try {
    if (!window.Tesseract) await loadScript(local('tesseract.min.js'));
    if ((await fetch(local('worker.min.js'))).ok) {
      return Tesseract.createWorker('eng', 1, {
        workerPath: local('worker.min.js'),
        corePath: local(''),
        langPath: local(''),
        workerBlobURL: false
      });
    }
  } catch (e) {}
  if (!window.Tesseract) await loadScript(OCR_CDN);
  return Tesseract.createWorker('eng');
}

let reader;

function getReader() {
  if (!reader) reader = makeReader().catch(e => { reader = null; throw e; });
  return reader;
}

async function prepImage(file) {
  const img = await createImageBitmap(file);
  const k = Math.min(2000 / Math.max(img.width, img.height), 3);
  const cv = document.createElement('canvas');
  cv.width = img.width * k;
  cv.height = img.height * k;
  const g = cv.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, cv.width, cv.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, cv.width, cv.height);
  cleanImage(g, cv.width, cv.height);
  return cv;
}

function cleanImage(g, w, h) {
  const image = g.getImageData(0, 0, w, h), px = image.data;
  const gray = new Uint8ClampedArray(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];

  const darkMode = gray.reduce((sum, v) => sum + v, 0) / gray.length < 128;
  for (let i = 0; i < gray.length; i++) gray[i] = ((darkMode ? 255 - gray[i] : gray[i]) - 128) * 1.3 + 128;

  const dark = gray.map(v => v < 160);
  const lines = [];
  const eraseLines = (count, length, step, gap) => {
    for (let line = 0; line < count; line++) {
      let run = 0;
      for (let p = 0; p <= length; p++) {
        const i = line * gap + p * step;
        if (p < length && dark[i]) run++;
        else {
          if (run > 120) for (let k = 1; k <= run; k++) lines.push(i - k * step);
          run = 0;
        }
      }
    }
  };
  eraseLines(h, w, 1, w);
  eraseLines(w, h, w, 1);
  lines.forEach(i => {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = Math.abs(dy) - 2; dx <= 2 - Math.abs(dy); dx++) gray[i + dy * w + dx] = 255;
    }
  });

  gray.forEach((v, i) => px.fill(v, i * 4, i * 4 + 3));
  g.putImageData(image, 0, 0);
}

function findGap(cv) {
  const { width, height } = cv;
  const px = cv.getContext('2d').getImageData(0, 0, width, height).data;
  let best = 0, bestRun = 0, run = 0;
  for (let x = Math.floor(width * 0.35); x < width * 0.65; x++) {
    let ink = 0;
    for (let y = 0; y < height; y += 2) if (px[(y * width + x) * 4] < 160) ink++;
    if (ink < 3) {
      run++;
      if (run > bestRun) { bestRun = run; best = x - run / 2; }
    } else run = 0;
  }
  return bestRun > width * 0.01 ? Math.round(best) : 0;
}

function textRows(words) {
  const rows = [];
  const mid = w => (w.bbox.y0 + w.bbox.y1) / 2;
  words.slice().sort((a, b) => mid(a) - mid(b)).forEach(w => {
    const row = rows[rows.length - 1];
    if (row && mid(w) - row.mid < (w.bbox.y1 - w.bbox.y0) * 0.6) row.words.push(w);
    else rows.push({ mid: mid(w), words: [w] });
  });
  return rows.map(r => r.words.sort((a, b) => a.bbox.x0 - b.bbox.x0).map(w => w.text).join(' '));
}

const isRating = t => /^[1-5]\.\d\d?$/.test(t);

function parsePoints(lines) {
  const rows = lines.map(line => line.toLowerCase()
    .replace(/(\d)\s*[,.·]\s*(?=\d)/g, '$1.')
    .match(/below|less than|under|<|\d+(?:\.\d+)?/g) || []);
  const gradeFirst = rows.filter(r => r.length > 1 && isRating(r[0])).length > rows.filter(r => r.length > 1 && isRating(r[r.length - 1])).length;

  const groups = [];
  rows.forEach(row => {
    let group = { r: '', nums: [] };
    row.forEach(t => {
      if (!isRating(t)) group.nums.push(t);
      else if (gradeFirst) groups.push(group = { r: t, nums: [] });
      else {
        groups.push({ r: t, nums: group.nums });
        group = { r: '', nums: [] };
      }
    });
    if (!gradeFirst && group.nums.length > 1) groups.push(group);
  });

  const byLow = new Map();
  groups.forEach(({ r, nums }) => {
    const values = nums.filter(t => !isNaN(t) && +t <= 100);
    if (!values.length) return;
    const lo = nums.length > values.length && values.length === 1 ? '0' : values.reduce((a, b) => +b < +a ? b : a);
    const hi = Math.max(...values.map(Number));
    if (!(byLow.get(+lo) || {}).r) byLow.set(+lo, { lo, hi, r });
  });
  const table = [...byLow.values()].sort((a, b) => b.lo - a.lo);
  const places = Math.max(0, ...table.map(p => (p.lo.split('.')[1] || '').length));
  table.forEach(p => { p.lo = (+p.lo).toFixed(places); });
  return table;
}

function isComplete(rows) {
  return rows.length > 1 && rows.every((p, i) => {
    const above = rows[i - 1];
    if (!p.r) return false;
    if (!above) return p.hi === +p.lo || p.hi >= 99;
    return +p.r > +above.r && (p.hi === +p.lo || above.lo - p.hi <= 1.01);
  });
}

function mergeRows(first, second) {
  if (isComplete(second)) return second;
  const byLow = new Map();
  [...first, ...second.filter(p => p.r)].forEach(p => byLow.set(+p.lo, p));
  return [...byLow.values()].sort((a, b) => b.lo - a.lo);
}

function textStrips(cv) {
  const { width, height } = cv;
  const px = cv.getContext('2d').getImageData(0, 0, width, height).data;
  const strips = [];
  let top = -1;
  for (let y = 0; y <= height; y++) {
    let ink = 0;
    for (let x = 0; y < height && x < width; x++) if (px[(y * width + x) * 4] < 160) ink++;
    if (ink > 2) {
      if (top < 0) top = y;
    } else if (top >= 0) {
      if (y - top > 10) {
        const from = Math.max(0, top - 8);
        strips.push({ left: 0, top: from, width, height: Math.min(height, y + 8) - from });
      }
      top = -1;
    }
  }
  return strips;
}

function parseScale(lines) {
  const points = parsePoints(lines);
  return points.filter(p => p.r).length >= 3 ? points : parseNumbers(lines);
}

function parseNumbers(lines) {
  const N = '(\\d+(?:\\.\\d+)?)';
  const pattern = new RegExp(
    '(?:below|less than|under|<)\\s*' + N + '|' + N + '\\s*(?:and |& ?)(?:below|lower)|' +
    N + '\\s*(?:(?:and |& ?)(?:above|up|higher)|\\+)|' + N + '\\s*(?:-|~|to)\\s*' + N + '|' + N, 'g');

  const rows = lines.map(line => {
    const text = line.toLowerCase()
      .replace(/[–—−_]/g, '-')
      .replace(/(\d)\s*[,.·]\s*(?=\d)/g, '$1.')
      .replace(/(\d)o|o(?=\d)/g, '$10')
      .replace(/(\d)[il]|\b[il](?=[\d.])/g, '$11')
      .replace(/[%|[\](){}=:]/g, ' ')
      .replace(/-{2,}/g, '-');

    const found = [...text.matchAll(pattern)].map(m => {
      if (m[1] || m[2]) return { lo: '0' };
      if (m[3]) return { lo: m[3] };
      if (m[4]) return { lo: +m[4] < +m[5] ? m[4] : m[5], range: true };
      return { lo: m[6], n: true };
    });

    for (let i = 0; i < found.length - 1; i++) {
      const a = found[i], b = found[i + 1];
      const decimals = [a, b].every(t => /^\d+\.\d\d$/.test(t.lo));
      if (a.n && b.n && +b.lo > +a.lo && (decimals || (found.length > 2 && +a.lo > 5))) {
        found.splice(i, 2, { lo: a.lo, range: true });
      }
    }
    return found;
  }).filter(r => r.length > 1 || (r.length && r[0].range));

  const gradeFirst = rows.filter(([a, b]) => a.n && (b.range || (+a.lo <= 5 && +b.lo > 5))).length > rows.length / 2;

  const pairs = [];
  rows.forEach(r => {
    for (let i = 0; i < r.length; i++) {
      const a = r[i], b = r[i + 1];
      const pct = gradeFirst ? b : a, grade = gradeFirst ? a : b;
      if (b && grade.n) {
        pairs.push({ lo: pct.lo, r: grade.lo });
        i++;
      } else if (a.range) pairs.push({ lo: a.lo, r: '' });
    }
  });

  const byLow = new Map();
  const decimalTable = pairs.filter(p => p.lo.includes('.')).length > pairs.length / 2;
  pairs.forEach(p => {
    if (+p.r > 100) p.r = '';
    if (decimalTable && p.r === '' && !p.lo.includes('.')) return;
    if (+p.lo <= 100 && !(byLow.get(+p.lo) || {}).r) byLow.set(+p.lo, { lo: p.lo.replace(/^0+(?=\d)/, ''), r: p.r });
  });
  const table = [...byLow.values()].sort((a, b) => b.lo - a.lo);
  fillGrades(table);
  return table;
}

function fillGrades(rows) {
  const sure = rows.map((p, i) => p.r !== '' && rows.some((q, j) => j !== i && Math.abs(i - j) <= 3 && q.r - p.r === i - j));
  const anchors = rows.map((p, i) => i).filter(i => sure[i]);
  rows.forEach((p, i) => {
    if (sure[i]) return;
    const before = anchors.filter(j => j < i).pop(), after = anchors.find(j => j > i);
    if (before !== undefined && after !== undefined) {
      if (rows[before].r - rows[after].r === after - before) p.r = String(rows[before].r - (i - before));
    } else if (after !== undefined) {
      p.r = String(Math.min(+rows[after].r + after - i, 100));
    }
  });
}

async function readTable(input) {
  const file = input.files[0], course = thisCourse();
  if (!file) return;
  input.disabled = true;
  try {
    const worker = await getReader();
    const image = await prepImage(file);
    const read = async (mode, chars, area) => {
      await worker.setParameters({ tessedit_pageseg_mode: mode, tessedit_char_whitelist: chars });
      const { data } = await worker.recognize(image, area ? { rectangle: area } : {});
      return parseScale(textRows(data.words.filter(w => !/^[|[\]_]+$/.test(w.text))));
    };
    const score = list => list.filter(p => p.r).length;
    let rows = [];
    const cut = findGap(image);
    if (cut) {
      const left = await read('6', '', { left: 0, top: 0, width: cut, height: image.height });
      const right = await read('6', '', { left: cut, top: 0, width: image.width - cut, height: image.height });
      if (score(left) > 2 && score(right) > 2) rows = [...left, ...right].sort((a, b) => b.lo - a.lo);
    }
    if (!rows.length) rows = await read('6', '');
    const numeric = !rows.length || rows.some(p => +p.r > 5);
    if (numeric && rows.some((p, i) => !p.r || (i && rows[i - 1].r - p.r > 1))) {
      const digits = await read('4', '0123456789.-');
      if (score(digits) > score(rows)) rows = digits;
    }
    if (!numeric && !isComplete(rows)) {
      await worker.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: '' });
      const lines = [];
      for (const rectangle of textStrips(image)) lines.push((await worker.recognize(image, { rectangle })).data.text.trim());
      rows = mergeRows(rows, parsePoints(lines));
    }
    if (score(rows) < 2) throw new Error('no table found');
    allData.courses.forEach(c => { c.src = c === course; });
    shareScale(rows);
    course.scale = defaultScale();
    saveStuff();
    if (screen === 'course') drawEverything();
  } catch (e) {
    grab('mt').textContent = 'Could not read the table';
    grab('mb').textContent = 'Try a clearer, cropped image. (' + (e.message || e) + ')';
    grab('mod').hidden = false;
  }
  input.disabled = false;
  input.value = '';
}