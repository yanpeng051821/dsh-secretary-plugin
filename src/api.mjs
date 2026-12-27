export async function request(path, body, secretaryId) {
  const url = new URL(`api/cognitive-secretary/${path}`, document.baseURI);
  if (secretaryId) url.searchParams.set('secretaryId', secretaryId);
  const response = await fetch(url, body === undefined ? { credentials: 'same-origin' } : { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) { const error = new Error(data.error?.message ?? `HTTP ${response.status}`); error.code = data.error?.code; throw error; }
  return data;
}
