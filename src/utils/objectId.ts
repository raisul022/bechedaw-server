import { ObjectId } from 'mongodb';

export function normalizeParam(id: string | string[] | undefined): string {
  if (!id) return '';
  return Array.isArray(id) ? id[0] || '' : id;
}

export function toObjectId(id: string | string[] | undefined): ObjectId | null {
  const val = normalizeParam(id);
  if (!val || !ObjectId.isValid(val)) return null;
  return new ObjectId(val);
}

export function buildIdFilter(id: string | string[] | undefined): Record<string, unknown> {
  const val = normalizeParam(id);
  const oid = toObjectId(val);
  if (oid) {
    return { $or: [{ _id: oid }, { _id: val }, { id: val }] };
  }
  return { $or: [{ _id: val }, { id: val }] };
}
