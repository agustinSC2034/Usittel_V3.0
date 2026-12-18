# Hoja de ruta de mejoras — Usittel_V3.0

Plan gradual para la web pública de `usittel.com.ar`. Mi USITTEL, `autogestion/` y todos los `.htaccess` quedan fuera de alcance. La publicación en cPanel la hace Agustín.

> [!NOTE]
> El portal `autogestion/` queda fuera de esta hoja de ruta salvo que indiques lo contrario.

## Resumen de progreso

| Fase | Enfoque | Estado | Riesgo |
| --- | --- | --- | --- |
| 1 | Shell compartido y arreglos rápidos de HTML/CSS/JS | Completada | Bajo |
| 2 | Conversión por WhatsApp y tracking | Completada | Bajo |
| 3 | SEO técnico y local (Tandil) | Completada | Bajo |
| 4 | Performance, caché y medios | Completada en GitHub (caché de Apache fuera de alcance) | Medio |
| 5 | Fuente única de precios y ajustes de contenido | Pendiente | Medio |
| 6 | Limpieza, seguridad Apache y documentación | Pendiente | Bajo–Medio |

---

## Fase 1 — Shell compartido y arreglos rápidos

**Objetivo:** dejar `npm run check:public-shell` en verde y corregir bugs puntuales sin cambiar la estructura comercial.

- [x] Actualizar [includes/public/footer.html](includes/public/footer.html):
  - Incorporado el 3er WhatsApp (`+54 9 249 469-5260`).
  - Teléfonos clickeables (`tel:08001994545` y `wa.me/...`).
  - Copyright actualizado `© 2025` → `© 2026`.
  - `target="_blank" rel="noopener noreferrer"` en Facebook, Instagram y WhatsApp social; quitado `#` final del enlace de Facebook.
- [x] Actualizar [includes/public/header.html](includes/public/header.html): `href="{{base}}#"` → `href="{{base}}index.html"` para Home y logo desktop.
- [x] Ejecutar `node scripts/build-public-shell.cjs` y verificar `npm run check:public-shell` en verde (actualizó todas las páginas migradas y las 6 páginas 404).
- [x] Reemplazar `text-black-600` por `text-gray-900` (3 en [index.html](index.html#L280) y 3 en [pages/tv/index.html](pages/tv/index.html#L136)).
- [x] Arreglar en [js/home-plans.js](js/home-plans.js):
  - Acordeón *"Condiciones de la promoción"* independiente por tarjeta con `id` y `aria-controls`.
  - Quitado espacio inicial en `"USITTEL TV"`.
  - Mantenido texto de `Fibra 500` (*precio fijo durante los primeros 6 meses*).
- [x] Corregir en [pages/tv/index.html](pages/tv/index.html#L140-L246): fallback `.png` en `<picture>` de HBO y Universal+, y `poster` `.webp` en el video de Sensa TV.

**Verificación:** `npm run check:public-shell` (OK), `npm run test:coverage` (15/15), `npm run test:mesh` (72/72). `node_modules` no está instalado localmente, así que `tailwindcss` no se recompiló (`text-gray-900` ya existe en `assets/css/tailwind.output.css`).

---

## Fase 2 — Conversión por WhatsApp y tracking

**Objetivo:** que cada consulta llegue a WhatsApp con contexto real y medir mejor las conversiones de Google Ads.

- [x] Agregar `?text=` contextual y `data-wa-intent` en todos los CTAs de planes, productos, soporte y baja (`index.html`, `js/home-plans.js`, `pages/internet/`, `pages/tv/`, `pages/mesh/`, `js/mesh-calculator.js`, `pages/empresas/`, `pages/centro_de_ayuda/`, `pages/baja/`).
- [x] En [js/coverage-validator.js](js/coverage-validator.js), incluir en el mensaje de WhatsApp la calle, altura y estado obtenido (`available`, `planned`, `outside`, `unknown`, `review`).
- [x] En [assets/js/whatsapp-ads-tracking.js](assets/js/whatsapp-ads-tracking.js) e [internet-fibra-optica-tandil/index.html](internet-fibra-optica-tandil/index.html), armar el mensaje según `data-whatsapp-source` en vez de pisar todos los botones con `"Hola!"`.
- [x] En [js/site-tracking.js](js/site-tracking.js), separar clics de `support`/`cancellation` (evento `whatsapp_support_click`) de la conversión comercial de Google Ads (`sales`/`coverage`/genérico).

**Verificación:** `npm run check:public-shell` (OK), `npm run test:coverage` (15/15), `npm run test:mesh` (72/72) y `node --check` en los 5 scripts JS editados.

---

## Fase 3 — SEO técnico y local

**Objetivo:** mejorar indexación, vistas previas al compartir enlaces y posicionamiento local en Tandil.

- [x] Crear [robots.txt](robots.txt) y [sitemap.xml](sitemap.xml) (17 URLs públicas, excluyendo `autogestion/`, `expo/` y carpetas internas) e incluir ambos en [`.cpanel.yml`](.cpanel.yml).
- [x] Agregar `<link rel="canonical">` y `og:url` en las 16 páginas públicas que no los tenían (12 principales + 4 instructivos).
- [x] Pasar `og:image` y `twitter:image` a URL absoluta `https://usittel.com.ar/assets/img/logos/usittel-logo_and_name.png` y completar Open Graph/Twitter en [datos-personales/index.html](datos-personales/index.html).
- [x] Sumar JSON-LD:
  - `LocalBusiness` + `FAQPage` (4 preguntas visibles) en [index.html](index.html).
  - `LocalBusiness` en [pages/contacto/index.html](pages/contacto/index.html).

**Verificación:** `sitemap.xml` válido (17 entradas), JSON-LD parseado sin errores en `index.html` y `pages/contacto/index.html`, 17/17 páginas con `canonical` + `og:image` + `twitter:image` absolutas, y `npm run check:public-shell` en verde. *(Queda pendiente evaluar `FAQPage` en `pages/centro_de_ayuda/index.html` si se quiere ampliar en otra iteración.)*

---

## Fase 4 — Performance y medios

- [x] Versionar con SHA-256 del contenido los CSS/JS propios de las páginas públicas del shell y de la landing de Tandil. Los recursos externos y rutas no gestionadas quedan intactos; el hash permite invalidar la versión previa, pero no cambia el tiempo de caché del servidor.
- [x] Diferir el controlador de Central Chat y los tres scripts de cobertura, manteniendo su orden. Cargar Central solo al abrir el chat (incluido `?chat=open`), con alternativa de WhatsApp ante un fallo.
- [x] Cargar variantes WebP adaptadas a móvil para las diapositivas 2–7 del carrusel; solicitar cada diapositiva a medida que aparece y conservar las imágenes de escritorio.
- [x] Retirar cinco PNG/JPG pesados sin referencias en el código versionado. Los WebP se mantienen.
- [x] Optimizar Sensa TV manteniendo H.264/AAC, 1080p, 25 fps, su póster y `preload="none"`. El video baja de 19,8 a 3,66 MB; se verificó la decodificación y la similitud visual (SSIM 0,9987).
- [ ] Cambiar la política de caché de Apache: omitido por instrucción. La fase no modifica ningún `.htaccess`.

**Verificación:** `npm run check:public-shell`, `npm run test:coverage`, `npm run test:mesh`, `node --check` en los scripts tocados y prueba local en Chromium. Tailwind no se recompiló.

---

## Fase 5 — Fuente única de precios y contenido
**Objetivo:** actualizar precios en un solo lugar y eliminar referencias viejas.

- [ ] Definir un archivo central de planes/precios (ej. `data/plans.json`) y evaluar inyectar precios en build-time desde `scripts/build-public-shell.cjs` para Home, Internet, TV, Mesh y landing de Ads.
- [ ] Actualizar el ejemplo de primera factura en [pages/centro_de_ayuda/index.html](pages/centro_de_ayuda/index.html#L752-L760) (`$15.999` / `$24.532`).
- [ ] Revisar el enlace interno `http://10.85.0.10/speedtest/` en [pages/centro_de_ayuda/index.html](pages/centro_de_ayuda/index.html#L561) (aclarar que es solo dentro de la red Usittel o reemplazarlo).
- [ ] Evaluar estrategia para el rate limit global de [includes/coverage-geocode.php](includes/coverage-geocode.php) en picos de tráfico.

**Verificación:** `npm run build:public`, `npm run test:coverage`, `npm run test:mesh` y comparación de precios entre todas las páginas.

---

## Fase 6 — Limpieza, seguridad Apache y documentación

**Objetivo:** reducir superficie de mantenimiento y endurecer configuración.

- [ ] Eliminar o archivar archivos sin uso ([assets/js/main.js](assets/js/main.js) y [assets/css/main.css](assets/css/main.css)) y confirmar si [js/attention-preview.js](js/attention-preview.js) debe seguir cargándose en `pages/centro_de_ayuda/index.html`.
- [ ] Actualizar cabeceras en [`.htaccess`](.htaccess): reemplazar `X-XSS-Protection`, agregar `Strict-Transport-Security`, `Permissions-Policy`, `Content-Security-Policy-Report-Only` y ampliar bloqueo a `.md`/`.cjs`/`.ps1`/`.yml`.
- [ ] Documentar estructura y comandos en [readme.md](readme.md), actualizar [docs/public-design.md](docs/public-design.md) sobre el estado del webchat y reemplazar el script `"test"` placeholder en [package.json](package.json#L20).

**Verificación:** `npm test` (ejecutando `check:public-shell` + `test:coverage` + `test:mesh`) y revisión manual de `.htaccess`.

---

## Decisiones pendientes para la fase 5

- Confirmar qué importes mostrar en el ejemplo de primera factura.
- Confirmar si se conserva el enlace interno de Speedtest con una aclaración o se reemplaza por un destino autorizado.
