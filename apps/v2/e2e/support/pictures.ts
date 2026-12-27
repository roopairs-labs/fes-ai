import { crc32, deflateSync } from "node:zlib";

/* OpenRouter's picture maker. The prompt says how big the picture is, like
   "1536x1024". Its edges are red, so a test can tell when they are cut off. */
export async function answerPictures(request: Request): Promise<Response> {
  const { prompt }: { prompt: string } = await request.json();
  const [, width, height] = /(\d+)x(\d+)/.exec(prompt) ?? ["", "1024", "1024"];
  return Response.json({ data: [{ b64_json: picture(Number(width), Number(height)).toString("base64") }], usage: { cost: 0 } });
}

const RED = [220, 40, 40];
const GRAY = [190, 200, 205];

function picture(width: number, height: number): Buffer {
  const edge = Math.round(Math.min(width, height) / 20);
  const rows = Array.from({ length: height }, (_, y) => {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) {
      const outside = x < edge || y < edge || x >= width - edge || y >= height - edge;
      row.set(outside ? RED : GRAY, 1 + x * 3);
    }
    return row;
  });
  const size = Buffer.alloc(13);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  size.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", size),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function chunk(name: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(name), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, check]);
}
