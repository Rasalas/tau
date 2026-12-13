/** Enforce the limit on the decoded stream too, even with no Content-Length. */
export async function catalogBytes(response: Response, maxBytes: number): Promise<Buffer> {
  if (response.status !== 200 || !response.body || Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    throw new Error("Invalid model catalog response (HTTP " + response.status + ")");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error("Model catalog exceeds the size limit");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

export async function catalogText(response: Response, maxBytes: number): Promise<string> {
  return (await catalogBytes(response, maxBytes)).toString("utf8");
}
