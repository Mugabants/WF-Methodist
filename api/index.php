<?php
declare(strict_types=1);

// Vercel entry point. vercel.json sends every /api/* request here; the app's own front controller does the rest.
// Static files (/, /app/, /admin/, /assets/) are served by Vercel straight from public/.
require __DIR__ . '/../public/index.php';
