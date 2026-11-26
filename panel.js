window.addEventListener("message", (event) => {
  if (event.origin !== "http://127.0.0.1:3939") {
    return;
  }
  const message = event.data || {};
  handle(message).then((response) => {
    event.source.postMessage(response, event.origin);
  }).catch((error) => {
    event.source.postMessage(
      { error: String(error && error.message ? error.message : error) },
      event.origin
    );
  });
});
