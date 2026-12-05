/* A remembered browser holds a non-exportable signing key. The server stores its public key. */
class AudiotelDevice {
  constructor(origin) {
    this.origin = origin;
  }

  async storage(method, value) {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('pgi-posting-audiotel', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('access');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
      open.onblocked = () => reject(new Error('Stockage Audiotel indisponible.'));
    });
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction('access', method === 'get' ? 'readonly' : 'readwrite');
        const store = transaction.objectStore('access');
        const request = method === 'put' ? store.put(value, 'device') : store[method]('device');
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(transaction.error);
        transaction.onerror = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
  }

  async request(operation, data, session) {
    const headers = { 'Content-Type': 'application/json' };
    if (session) headers.Authorization = 'Bearer ' + session;
    const response = await fetch(this.origin + '/audiotel/api/device/' + operation, {
      method: 'POST', headers, body: JSON.stringify(data), cache: 'no-store', redirect: 'error'
    });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.error || 'Accès Audiotel indisponible.');
      error.status = response.status;
      throw error;
    }
    return result;
  }

  async prove(device, action) {
    const { deviceId, privateKey } = device;
    const { challenge } = await this.request('challenge', { deviceId, action });
    const message = new TextEncoder().encode('pgi-audiotel-device-v1:' + deviceId + ':' + action + ':' + challenge);
    const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, message);
    const signature = Array.from(new Uint8Array(signed), byte => byte.toString(16).padStart(2, '0')).join('');
    return this.request('prove', { deviceId, action, challenge, signature });
  }

  async remember(session) {
    const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const device = { deviceId: crypto.randomUUID().replace(/-/g, ''), privateKey };
    const publicJwk = await crypto.subtle.exportKey('jwk', publicKey);
    await this.storage('put', device);
    try {
      await this.request('remember', { deviceId: device.deviceId, publicKey: publicJwk }, session);
    } catch (error) {
      await this.storage('delete').catch(() => {});
      throw error;
    }
  }

  async restore() {
    const device = await this.storage('get').catch(() => null);
    if (!device) return '';
    try {
      const { session } = await this.prove(device, 'restore');
      return session;
    } catch (error) {
      if (error.status !== 401) throw error;
      await this.storage('delete').catch(() => {});
      return '';
    }
  }

  async forget(session) {
    const device = await this.storage('get').catch(() => null);
    if (device) {
      try {
        await this.prove(device, 'forget');
      } catch (error) {
        if (error.status !== 401) throw error;
      }
      await this.storage('delete');
    }
    if (session) {
      try {
        await this.request('end-session', {}, session);
      } catch (error) {
        if (error.status !== 401) throw error;
      }
    }
  }
}
