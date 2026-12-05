// The background map for the After Effects export: the area of the composition rendered as an
// image with the dashboard's own map, light or dark, and a ZIP that carries it with the script.

// Pixels per pixel of the composition: 2 gives a 3840×2160 image, 4 one of 7680×4320, sharp
// when zooming in four times in AE.
const AE_MAP_PIXEL_RATIOS = { "4k": 2, "8k": 4 };
// A single spot would ask for an absurd zoom; closer than this the tiles hold nothing new anyway.
const AE_MAP_MAX_ZOOM = 18;
const AE_MAP_TIMEOUT_MS = 45_000;

const aeMercX = (lon) => (lon + 180) / 360;
const aeMercY = (lat) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
const aeUnmercY = (y) => (180 / Math.PI) * Math.atan(Math.sinh(Math.PI - 2 * Math.PI * y));

// The largest canvas side this graphics card draws; MapLibre lowers the pixel ratio to fit it.
function aeMaxCanvasSide() {
  const gl = document.createElement("canvas").getContext("webgl2") ?? document.createElement("canvas").getContext("webgl");
  const side = gl ? Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_TEXTURE_SIZE)) : 4096;
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return side;
}

// Renders frame ({ width, height, west, east, north, south }) and resolves with the PNG, its size
// and the corners the image really shows, which the script places it by.
async function renderAeMap(frame, theme, resolution = "4k") {
  const box = document.createElement("div");
  box.style.cssText = `position:fixed;top:0;left:${-frame.width - 200}px;width:${frame.width}px;height:${frame.height}px;pointer-events:none;`;
  document.body.append(box);
  const spanX = aeMercX(frame.east) - aeMercX(frame.west);
  // MapLibre's world is 512 px wide at zoom 0.
  const zoom = Math.min(AE_MAP_MAX_ZOOM, Math.log2(frame.width / (512 * spanX)));
  const center = [(frame.west + frame.east) / 2, aeUnmercY((aeMercY(frame.north) + aeMercY(frame.south)) / 2)];
  const dark = theme === "dark";
  const mapView = new maplibregl.Map({
    container: box,
    style: MAP_STYLES[theme],
    center,
    zoom,
    pixelRatio: AE_MAP_PIXEL_RATIOS[resolution] ?? AE_MAP_PIXEL_RATIOS["4k"],
    maxCanvasSize: [aeMaxCanvasSide(), aeMaxCanvasSide()],
    interactive: false,
    attributionControl: false,
    renderWorldCopies: false,
    fadeDuration: 0,
    // The image is read from the canvas after drawing.
    canvasContextAttributes: { preserveDrawingBuffer: true },
  });
  if (dark) mapView.setStyle(MAP_STYLES.dark, { diff: false, transformStyle: transformStyle(true) });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Die Karte hat zu lange zum Laden gebraucht. Bitte noch einmal versuchen.")), AE_MAP_TIMEOUT_MS);
      mapView.on("error", (event) => console.warn("Map for the export:", event.error?.message));
      // Idle: the style, every tile and every label are drawn.
      mapView.once("load", () =>
        mapView.once("idle", () => {
          clearTimeout(timer);
          resolve();
        })
      );
    });
    const bounds = mapView.getBounds();
    const canvas = mapView.getCanvas();
    const blob = await new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Das Kartenbild ließ sich nicht erzeugen."))), "image/png")
    );
    return { blob, width: canvas.width, height: canvas.height, west: bounds.getWest(), east: bounds.getEast(), north: bounds.getNorth(), south: bounds.getSouth() };
  } finally {
    mapView.remove();
    box.remove();
  }
}

// ZIP without compression: a PNG does not shrink anyway, and it needs no library.
const AE_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function aeCrc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = AE_CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// files: [{ name, bytes: Uint8Array }] -> Blob of a ZIP file.
function aeZip(files) {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const encoder = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.name);
    const crc = aeCrc32(file.bytes);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, file.bytes.length, true);
    local.setUint32(22, file.bytes.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    parts.push(local.buffer, name, file.bytes);

    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(10, 0, true);
    entry.setUint16(12, time, true);
    entry.setUint16(14, date, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, file.bytes.length, true);
    entry.setUint32(24, file.bytes.length, true);
    entry.setUint16(28, name.length, true);
    entry.setUint32(42, offset, true);
    central.push(entry.buffer, name);
    offset += 30 + name.length + file.bytes.length;
  }
  const centralSize = central.reduce((sum, part) => sum + part.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: "application/zip" });
}
