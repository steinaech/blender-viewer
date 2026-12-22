async function readConfig(name) {
  const response = await fetch('/config/' + name + '.json');
  if (!response.ok) throw new Error('Could not read ' + name + ' configuration');
  return response.json();
}

export async function loadConfig() {
  const [app, viewport, actions, catalog] = await Promise.all(
    ['app', 'viewport', 'input-actions', 'issue-catalog'].map(readConfig)
  );
  return { app, viewport, actions, catalog };
}
