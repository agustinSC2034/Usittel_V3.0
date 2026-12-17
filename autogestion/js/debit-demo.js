// These labels select isolated fictitious scenarios. They are never service credentials.
export function createDebitDemo(search = '') {
  const params = new URLSearchParams(search);
  let id = params.get('prueba') === '5' ? '5' : '1';
  const controls = params.get('validador') === '1';
  const states = new Map();
  const read = () => states.get(id) || null;
  return {
    controls,
    get id() { return id; },
    read,
    exampleIndex(method) {
      return id === '5' && method === 'card' ? 1 : 0;
    },
    submit(checked, consent) {
      if (read() || consent !== true || checked?.ok !== true) return read();
      // Only a separately confirmed bank response can make an enrollment active.
      states.set(id, 'pending');
      return read();
    },
    respond(answer) {
      if (controls && read() === 'pending' && ['active', 'rejected'].includes(answer)) {
        states.set(id, answer);
      }
      return read();
    },
    reset() { states.delete(id); },
    switchId() {
      if (controls) id = id === '1' ? '5' : '1';
      return id;
    },
  };
}
