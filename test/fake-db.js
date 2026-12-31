// نسخة مصغّرة من Firestore بالذاكرة، فيها بس اللي بيستخدمه السيرفر.
export class FakeDb {
  data = {};

  collection(name) {
    const read = (id) => {
      const value = this.data[name]?.[id];
      return { id, exists: value !== undefined, data: () => value && structuredClone(value) };
    };
    return {
      doc: (id) => ({
        name,
        id,
        read: () => read(id),
        get: async () => read(id),
        delete: async () => delete this.data[name]?.[id],
      }),
      get: async () => ({ docs: Object.keys(this.data[name] ?? {}).map(read) }),
      where: (field, op, values) => ({
        get: async () => ({
          docs: Object.keys(this.data[name] ?? {})
            .filter((id) => values.includes(this.data[name][id][field]))
            .map(read),
        }),
      }),
      orderBy: (field) => ({
        get: async () => ({
          docs: Object.keys(this.data[name] ?? {})
            .sort((a, b) => this.data[name][a][field] - this.data[name][b][field])
            .map(read),
        }),
      }),
    };
  }

  // الكتابة بتتأجل للآخر: لو صار خطأ بالنص، ما بينكتب إشي.
  async runTransaction(work) {
    const writes = [];
    const result = await work({
      get: async (ref) => {
        if (writes.length > 0) throw new Error('Reads must come before writes');
        return ref.read();
      },
      set: (ref, value, { merge = false } = {}) =>
        writes.push(() => {
          this.data[ref.name] ??= {};
          const old = merge ? this.data[ref.name][ref.id] : {};
          this.data[ref.name][ref.id] = { ...old, ...value };
        }),
      delete: (ref) => writes.push(() => delete this.data[ref.name]?.[ref.id]),
      update: (ref, value) =>
        writes.push(() => Object.assign(this.data[ref.name][ref.id], value)),
    });
    writes.forEach((write) => write());
    return result;
  }
}
