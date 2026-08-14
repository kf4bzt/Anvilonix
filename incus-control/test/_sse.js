// Shared test helper: builds a real WHATWG ReadableStream (the same shape a fetch
// Response's .body has) that emits each given string as a separate UTF-8-encoded
// chunk — exercises the actual getReader()/read() API used by lib/assistantProviders/
// sseParse.js and public/app.js's readSSE(), not a hand-rolled stand-in.
export function streamOf(chunks) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}
