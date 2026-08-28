import express from 'express';
import fs from 'fs';
import path from 'path';

// Minimal static server for the admin panel SPA. Rather than making people
// hand-edit a hardcoded URL in the HTML, we inject the admin API's base URL
// server-side from an environment variable at request time — on Railway
// that's the API service's public domain (Settings -> Networking on that
// service, or reference it directly if both services are in the same
// project: https://<api-service>.up.railway.app).
const app = express();

// Railway injects PORT for any service with public networking enabled.
const PORT = Number(process.env.PORT) || (process.env.ADMIN_PANEL_PORT ? Number(process.env.ADMIN_PANEL_PORT) : 5173);
const API_BASE = process.env.ADMIN_API_BASE_URL || 'http://localhost:4000';

const indexPath = path.join(__dirname, 'public', 'index.html');
const indexTemplate = fs.readFileSync(indexPath, 'utf-8');

app.get('/', (_req, res) => {
  const html = indexTemplate.replace('%%API_BASE%%', API_BASE);
  res.type('html').send(html);
});

app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`Admin panel UI available on port ${PORT}, pointed at API: ${API_BASE}`);
});
