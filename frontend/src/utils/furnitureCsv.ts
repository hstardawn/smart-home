import {
  FurnitureItemSchema,
  type FurnitureItem,
} from '../types/schema';

const HEADER_ALIASES: Record<string, string> = {
  id: 'id',
  name: 'name',
  category: 'category',
  roomid: 'roomId',
  room: 'roomId',
  deviceid: 'deviceId',
  device: 'deviceId',
  x: 'x',
  y: 'y',
  z: 'z',
  rotationy: 'rotationY',
  rotation: 'rotationY',
  yaw: 'rotationY',
  width: 'width',
  height: 'height',
  depth: 'depth',
  notes: 'notes',
};

function normalizeHeader(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/[\s_-]/g, '');
  return HEADER_ALIASES[key] ?? raw.trim();
}

/** RFC 4180 parser supporting quoted commas, escaped quotes and embedded newlines. */
export function parseCsvRows(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      if (field.length === 0) {
        inQuotes = true;
      } else {
        field += ch;
      }
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim().length > 0)) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (inQuotes) throw new Error('CSV 引号未闭合');
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim().length > 0)) rows.push(row);
  }
  return rows;
}

function parseFiniteNumber(value: string | undefined, label: string, rowNumber: number): number {
  const parsed = Number(String(value ?? '').trim());
  if (!Number.isFinite(parsed)) {
    throw new Error(`CSV 第 ${rowNumber} 行的 ${label} 不是有效数字`);
  }
  return parsed;
}

export function parseFurnitureCsv(text: string): FurnitureItem[] {
  const rows = parseCsvRows(text);
  if (rows.length < 2) throw new Error('CSV 内容为空或缺少数据行');

  const headers = rows[0].map(normalizeHeader);
  const indexOf = (name: string): number => headers.findIndex((header) => header === name);
  const required = ['name', 'category', 'roomId', 'x', 'y', 'z', 'width', 'height', 'depth'];
  const missing = required.filter((key) => indexOf(key) < 0);
  if (missing.length > 0) {
    throw new Error(`CSV 缺少必要列：${missing.join('、')}`);
  }

  const get = (row: string[], key: string): string => {
    const idx = indexOf(key);
    return idx >= 0 ? (row[idx] ?? '').trim() : '';
  };

  const items: FurnitureItem[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    const rowNumber = i + 1;
    if (row.length === 1 && !row[0].trim()) continue;
    if (row.length < headers.length) {
      throw new Error(`CSV 第 ${rowNumber} 行列数不足`);
    }
    const name = get(row, 'name') || `导入物品 ${i}`;
    const category = get(row, 'category') || 'other';
    const roomId = get(row, 'roomId') || 'room-living';
    const deviceId = get(row, 'deviceId');
    const id = get(row, 'id') || `furn-csv-${i}`;
    const position: [number, number, number] = [
      parseFiniteNumber(get(row, 'x'), 'x', rowNumber),
      parseFiniteNumber(get(row, 'y'), 'y', rowNumber),
      parseFiniteNumber(get(row, 'z'), 'z', rowNumber),
    ];
    const rotationValue = get(row, 'rotationY');
    const rotationY = rotationValue === '' ? 0 : parseFiniteNumber(rotationValue, 'rotationY', rowNumber);
    const dimensions: [number, number, number] = [
      parseFiniteNumber(get(row, 'width'), 'width', rowNumber),
      parseFiniteNumber(get(row, 'height'), 'height', rowNumber),
      parseFiniteNumber(get(row, 'depth'), 'depth', rowNumber),
    ];
    if (dimensions.some((value) => value <= 0)) {
      throw new Error(`CSV 第 ${rowNumber} 行的尺寸必须为正数`);
    }
    const notes = get(row, 'notes');
    items.push(
      FurnitureItemSchema.parse({
        id,
        name,
        category,
        roomId,
        deviceId: deviceId || null,
        position,
        rotationY,
        dimensions,
        notes: notes || undefined,
      })
    );
  }
  if (items.length === 0) throw new Error('CSV 中没有可导入的数据行');
  return items;
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function furnitureToCsv(items: FurnitureItem[]): string {
  const header = 'id,name,category,roomId,deviceId,x,y,z,rotationY,width,height,depth,notes';
  const rows = items.map((item) =>
    [
      item.id,
      item.name,
      item.category,
      item.roomId,
      item.deviceId ?? '',
      item.position[0],
      item.position[1],
      item.position[2],
      item.rotationY,
      item.dimensions[0],
      item.dimensions[1],
      item.dimensions[2],
      item.notes ?? '',
    ]
      .map(csvCell)
      .join(',')
  );
  return [header, ...rows].join('\r\n');
}
