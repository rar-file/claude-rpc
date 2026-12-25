// A small GIF writer: just enough for link previews. One 64-colour palette for
// the whole file. No dependencies, so the worker, the tests and the art
// generator all share it.

const MIN_CODE = 6;                    // 64 colours
const CLEAR = 1 << MIN_CODE, END = CLEAR + 1;

// LZW that works on runs of one colour instead of single pixels. Pixel art is
// nearly all long runs, so this does a small fraction of the steps, which is
// what keeps a first request inside the worker's CPU limit. It gives up a
// little size, because it only ever reuses codes for "colour c, n times".
//
// Every code sent adds an entry to the reader's table: the previous string
// plus the first pixel of this one. Inside a run that entry is "one longer",
// so the known lengths for a colour are always 1..top[c].
export function lzw(px) {
  let out = new Uint8Array(1 << 15), n = 0, block = 0; // block = where this sub-block's length byte sits
  let acc = 0, bits = 0, width = MIN_CODE + 1, next = END + 1;
  const top = new Uint16Array(CLEAR), known = Array.from({ length: CLEAR }, () => []); // known[c][n] = code for n of c
  out[n++] = MIN_CODE; block = n++;
  const emit = (code) => {
    acc |= code << bits; bits += width;
    while (bits >= 8) {
      if (n + 2 > out.length) { const big = new Uint8Array(out.length * 2); big.set(out); out = big; }
      out[n++] = acc & 255; acc >>>= 8; bits -= 8;
      if (n - block === 256) { out[block] = 255; block = n++; }
    }
  };
  top.fill(1); emit(CLEAR);

  // Four pixels at a time while a run lasts.
  const size = px.length, words = px.byteOffset % 4 ? null : new Uint32Array(px.buffer, px.byteOffset, size >> 2);
  let prevColour = -1, prevLen = 0;
  for (let i = 0; i < size;) {
    const c = px[i], start = i++;
    while (i < size && i & 3 && px[i] === c) i++;
    if (words && !(i & 3)) {
      const four = c * 0x01010101; let w = i >> 2;
      while (w < words.length && words[w] === four) w++;
      i = w << 2;
    }
    while (i < size && px[i] === c) i++;

    for (let left = i - start; left > 0;) {
      const longest = top[c], grows = prevColour === c && prevLen === longest;
      // `next` is the entry this very code creates: one longer than the last.
      const len = grows && left > longest ? longest + 1 : Math.min(left, longest);
      emit(len > longest ? next : len === 1 ? c : known[c][len]);
      left -= len;
      if (prevColour >= 0) {
        if (grows) { top[c] = longest + 1; known[c][longest + 1] = next; }
        if (++next === 1 << width && width < 12) width++;
      }
      prevColour = c; prevLen = len;
      if (next === 4095) { emit(CLEAR); top.fill(1); width = MIN_CODE + 1; next = END + 1; prevColour = -1; }
    }
  }
  emit(END);
  if (bits) out[n++] = acc & 255;
  if (n - block > 1) out[block] = n - block - 1; else n--; // drop an empty sub-block
  out[n++] = 0;
  return out.subarray(0, n);
}

const u16 = (v) => [v & 255, v >> 8];

export function header(w, h, palette) {
  const pal = new Uint8Array(192);
  palette.forEach((hex, i) => pal.set([1, 3, 5].map((o) => parseInt(hex.slice(o, o + 2), 16)), i * 3));
  return Uint8Array.from([
    ...[...'GIF89a'].map((c) => c.charCodeAt(0)), ...u16(w), ...u16(h), 0xd5, 0, 0, ...pal,
    0x21, 0xff, 11, ...[...'NETSCAPE2.0'].map((c) => c.charCodeAt(0)), 3, 1, 0, 0, 0, // loop forever
  ]);
}

// `clear` is a palette index to leave see-through, so a frame only has to
// carry the pixels that changed.
export function frame(px, { x = 0, y = 0, w, h, ms, clear = -1 }) {
  const data = lzw(px);
  const head = [0x21, 0xf9, 4, clear < 0 ? 4 : 5, ...u16(Math.round(ms / 10)), clear < 0 ? 0 : clear, 0,
    0x2c, ...u16(x), ...u16(y), ...u16(w), ...u16(h), 0];
  const out = new Uint8Array(head.length + data.length);
  out.set(head); out.set(data, head.length);
  return out;
}

export function join(parts) {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
