// A small template registry in Arcane's format, for the arcane suite, which
// serves it on 127.0.0.1:8060. The real one is https://registry.getarcane.app.
const fs = require("fs");
const path = require("path");

const LOCAL = "http://127.0.0.1:8060";
const entry = (id, name, tags) => ({ id, name, description: `${name} for the tests`, version: "1.0.0", author: "acme",
  compose_url: `${LOCAL}/templates/${id}/compose.yaml`, env_url: `${LOCAL}/templates/${id}/.env.example`,
  documentation_url: `https://github.com/acme/templates/tree/main/templates/${id}`, tags });

const files = {
  "registry.json": JSON.stringify({
    name: "Arcane Community Templates",
    description: "A test registry",
    author: "acme",
    url: "https://github.com/acme/templates",
    version: "1.0.0",
    // Only Actual has files: the suite opens no other. More templates than in
    // the default test catalog (catalog.js), so the suite can tell them apart
    templates: [ entry("actual", "Actual", [ "finance" ]),
      ...Array.from({ length: 119 }, (_, i) => entry(`app-${i + 1}`, `App ${i + 1}`, [ "tools" ])) ],
  }),
  "templates/actual/compose.yaml": `services:
  actual:
    image: docker.io/actualbudget/actual-server:latest
    restart: unless-stopped
    ports:
      - "\${APP_PORT:-5006}:5006"
    volumes:
      - \${BASE_PATH}/data:/data
`,
  "templates/actual/.env.example": `APP_PORT=5006
BASE_PATH=/data/compose/actual
`,
  // A URL that answers with a web page instead of JSON
  "page.html": "<!DOCTYPE html><html><body>Not a catalog</body></html>\n",
};

/**
 * Write the registry's files to a folder
 * @param {string} dir Folder, emptied first
 */
exports.writeRegistry = (dir) => {
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [ name, text ] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
};
