// A small template catalog in the Portainer format, and the compose files its
// templates point to. registry.js serves it under /github/, and seed-start.mts
// sends the test server's requests to raw.githubusercontent.com there, so the
// suites that open the App templates page need no internet access.
const DEFAULT_CATALOG = "Lissy93/portainer-templates/main/templates.json";

const REPO = "https://github.com/acme/stacks";
const compose = (title, categories, stackfile, more = {}) => ({ type: 3, title, name: title.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
  description: `${title} for the tests`, categories, platform: "linux", repository: { url: REPO, stackfile }, ...more });
const container = (title, categories, more = {}) => ({ type: 1, title, name: title.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
  description: `${title} for the tests`, categories, platform: "linux", image: "nginx:1.27", ...more });

const templates = [
  compose("2FAuth", [ "Security" ], "2fauth/compose.yml", {
    note: "Fill in the <b>app key</b> before you deploy.<br><br>Docs: <a href=\"https://docs.example.com\">docs</a>",
    env: [
      { name: "TWOFAUTH_APP_KEY", label: "App key (required)", description: "Exactly 32 characters" },
      { name: "TWOFAUTH_PORT", label: "Host port for the web UI", default: "8200" },
    ],
  }),
  container("Adguard", [ "Other" ], {
    image: "adguard/adguardhome:latest",
    // A logo on another site: the csp suite checks that the policy allows it. It never loads
    logo: "https://logo.invalid/adguard.png",
    env: [ { name: "PUID", label: "PUID", default: "1000" }, { name: "CONTEXT_PATH", label: "CONTEXT_PATH", default: "adguard home", preset: true } ],
    ports: [ "53:53/tcp", "53:53/udp", "80:80/tcp", "3000:3000/tcp" ],
    volumes: [ { container: "/opt/adguardhome/work", bind: "/portainer/Files/AppData/Adguard/Workdir" }, { container: "/opt/adguardhome/conf", bind: "/portainer/Files/AppData/Adguard/Conf" } ],
    restart_policy: "unless-stopped",
  }),
  container("Jellyfin", [ "Media" ], { image: "jellyfin/jellyfin:latest", ports: [ "8096:8096/tcp" ] }),
  // Builds its image from files Kontama doesn't copy
  compose("Jellyfin (stack)", [ "Media" ], "jellyfin/compose.yaml"),
  // Its compose file is gone from the repository
  compose("Lost app", [ "Productivity" ], "lost/compose.yaml"),
  // Kontama can't use these two
  { ...compose("Swarm app", [ "Productivity" ], "swarm/compose.yaml"), type: 2 },
  container("Windows app", [ "Productivity" ], { platform: "windows" }),
  // More than one page of cards (60), and enough to filter
  ...Array.from({ length: 55 }, (_, i) => container(`Database ${i + 1}`, [ "Database" ])),
  ...Array.from({ length: 12 }, (_, i) => container(`Document ${i + 1}`, [ "Productivity" ])),
];

const files = {
  [DEFAULT_CATALOG]: JSON.stringify({ version: "3", templates: templates.map((t, i) => ({ id: i + 1, ...t })) }),
  "acme/stacks/HEAD/2fauth/compose.yml": `services:
  2fauth:
    image: 2fauth/2fauth:10
    restart: unless-stopped
    ports:
      - "\${TWOFAUTH_PORT:-8200}:8000"
    environment:
      APP_KEY: \${TWOFAUTH_APP_KEY:?Set an app key of exactly 32 characters}
    volumes:
      - 2fauth-data:/2fauth

volumes:
  2fauth-data:
`,
  "acme/stacks/HEAD/jellyfin/compose.yaml": `services:
  jellyfin:
    build: .
    ports:
      - "5000:5000"
`,
};

/**
 * Answer a request for a file on raw.githubusercontent.com
 * @param {string} name Path there, without the first slash
 * @param {import("http").ServerResponse} res Response
 */
exports.serveGitHub = (name, res) => {
  const text = Object.hasOwn(files, name) ? files[name] : undefined;
  res.statusCode = text === undefined ? 404 : 200;
  res.setHeader("content-type", "text/plain; charset=utf-8");
  res.end(text ?? "404: Not Found");
};
