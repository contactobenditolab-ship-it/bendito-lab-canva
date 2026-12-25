// POST /api/contact — procesa los leads de los formularios públicos.
// - "contacto": email directo por Resend a contacto@benditolab.com, más
//   confirmación al visitante enlazando la newsletter de eventos o de
//   empresas según lo que haya marcado en el formulario.
// - "colaborador": se reenvía al mismo endpoint público que usa el propio
//   formulario /unete de Bendito OS (portal.benditolab.com), que crea el
//   perfil de colaborador pendiente de activar en el panel y avisa por
//   email a colaboradores@benditolab.com. Así la solicitud queda guardada
//   en su apartado dentro de OS, no solo como un email suelto. Además se
//   envía una confirmación al colaborador con la newsletter de colaboradores.
// - "upload-logo": sube a Supabase Storage el logo que un cliente adjunta
//   al pedir presupuesto (para mandarle un mockup). Vive aquí, no en su
//   propio archivo /api, porque el plan Hobby de Vercel tiene un límite
//   de 12 Serverless Functions por deployment y ya estaba al límite —
//   ver "Vercel" en CLAUDE.md.
// - Todos los leads (contacto, colaborador, cotizacion) avisan además por
//   Telegram (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID).
// - "cotizacion" (el "Pedir presupuesto" de cada artículo del catálogo) no
//   manda email a contacto@: crea la solicitud en Bendito OS, avisa por
//   Telegram y ahora también por email a contacto@benditolab.com
//   (enviarCotizacionAvisoEmail) para que no dependa solo del chat.
// Público (sin auth): lo llaman formularios de visitantes, no el admin.
const { dentroDelLimite, ipDesdeRequest } = require('../lib/rate-limit');
const { supabaseServiceClient } = require('../lib/common');
const { obtenerNewsletterHtml } = require('../lib/newsletter-html');
const { urlBaja, ponerEnlaceBaja } = require('../lib/baja');

// Newsletter maquetada como cuerpo de un email automático, con el
// "Darse de baja" de su pie apuntando a la baja real de ese destinatario
// (antes era href="#" y no hacía nada) y la cabecera List-Unsubscribe, que
// Gmail y Apple Mail muestran como botón "Cancelar suscripción".
async function newsletterParaEmail(pathname, email) {
  const url = urlBaja(email);
  const html = ponerEnlaceBaja(await obtenerNewsletterHtml(pathname), url);
  return { html, headers: { 'List-Unsubscribe': '<' + url + '>' } };
}

const BUCKET_LOGOS = 'sitio-imagenes';

const LOGO_MAX_BYTES = 4 * 1024 * 1024; // 4MB tras decodificar, igual que /api/upload-image
const LOGO_EXT_POR_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};

async function subirLogoPresupuesto(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
    throw new Error('Falta dataUrl');
  }
  const match = /^data:([^;,]+);base64,(.+)$/.exec(dataUrl);
  if (!match) throw new Error('dataUrl inválida');
  const mime = match[1];
  const ext = LOGO_EXT_POR_MIME[mime];
  if (!ext) throw new Error('Tipo de imagen no soportado: ' + mime);

  const buf = Buffer.from(match[2], 'base64');
  if (!buf.length) throw new Error('Imagen vacía');
  if (buf.length > LOGO_MAX_BYTES) throw new Error('Imagen demasiado grande (máx 4MB)');

  const storagePath = 'logos-presupuesto/' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;
  const cuerpo = new Blob([new Uint8Array(buf)], { type: mime });
  const supabase = supabaseServiceClient();
  const { error } = await supabase.storage.from(BUCKET_LOGOS).upload(storagePath, cuerpo, { contentType: mime, upsert: false });
  if (error) throw new Error('Error subiendo el logo: ' + error.message);
  const { data } = supabase.storage.from(BUCKET_LOGOS).getPublicUrl(storagePath);
  return data.publicUrl;
}

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const OS_COLABORADOR_URL = 'https://portal.benditolab.com/api/public/colaborador-solicitud';
const OS_COTIZACION_URL = 'https://portal.benditolab.com/api/public/cotizacion';
const OS_CONTACTO_URL = 'https://portal.benditolab.com/api/public/contacto';

const FISICOS = ['Finca', 'Restaurante', 'Hotel', 'Espacio de eventos'];

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function esEmailValido(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function valorUtil(v) {
  return v && v !== '-' ? v : '';
}

// Antes la newsletter de colaboradores se excluía aquí a propósito: debía
// enviarse solo desde el formulario dedicado "Únete" (type === 'colaborador',
// ver enviarColaboradorConfirmacion). Pero ese formulario ya no existe en
// colaboradores.html (se perdió en una restauración anterior del archivo,
// ver PR #89 — la página no tiene ningún <form>), así que el único sitio
// real donde un visitante puede marcar "quiero ser colaborador" es el
// select tipo_contacto de este formulario general. Sin esta entrada, esos
// visitantes nunca recibían ninguna newsletter.
const NEWSLETTER_POR_TIPO = {
  eventos: { path: '/newsletter-eventos.html', etiqueta: 'eventos' },
  b2b: { path: '/newsletter-empresas.html', etiqueta: 'empresas' },
  colaboradores: { path: '/newsletter-colaboradores.html', etiqueta: 'colaboradores' },
};

const SITE_BASE = 'https://www.benditolab.com';

async function enviarEmailResend(payload) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${RESEND_API_KEY}`,
    },
    body: JSON.stringify(payload),
  });
  if (!r.ok) {
    const detalle = await r.text().catch(() => '');
    throw new Error('Resend respondió ' + r.status + ': ' + detalle);
  }
}

async function enviarContactoEmail(data) {
  if (!RESEND_API_KEY) {
    throw new Error('RESEND_API_KEY no configurada en el servidor');
  }
  const filas = Object.entries(data)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `<p><strong>${escapeHtml(k)}:</strong> ${escapeHtml(v)}</p>`)
    .join('');

  const emailPayload = {
    from: 'Bendito Lab <no-reply@benditolab.com>',
    to: 'contacto@benditolab.com',
    subject: `Nuevo contacto web: ${data.nombre}`,
    html: `<h2>Nuevo mensaje de contacto</h2>${filas}`,
  };
  if (esEmailValido(data.email)) {
    emailPayload.reply_to = data.email;
  }

  await enviarEmailResend(emailPayload);

  // Confirmación al visitante: además de avisar que hemos recibido su
  // mensaje, le enlazamos la newsletter que corresponde según haya
  // marcado "eventos" o "b2b" en el formulario. La opción "colaboradores"
  // no enlaza newsletter aquí: esa solo se envía desde el formulario
  // Únete (ver enviarColaboradorConfirmacion).
  if (esEmailValido(data.email)) {
    const newsletter = NEWSLETTER_POR_TIPO[data.tipo_contacto];
    if (newsletter) {
      const asuntoConfirmacion = 'Hemos recibido tu mensaje · Bendito Lab';
      try {
        const { html, headers } = await newsletterParaEmail(newsletter.path, data.email);
        await enviarEmailResend({ from: 'Bendito Lab <no-reply@benditolab.com>', to: data.email, subject: asuntoConfirmacion, html, headers });
      } catch (e) {
        // Si falla la carga de la newsletter (sitio caído, etc.), se manda
        // igualmente un email de confirmación con enlace en vez de dejar al
        // visitante sin ninguna respuesta.
        console.error('No se pudo incrustar la newsletter de ' + newsletter.etiqueta + ', se envía con enlace:', e.message);
        await enviarEmailResend({
          from: 'Bendito Lab <no-reply@benditolab.com>',
          to: data.email,
          subject: asuntoConfirmacion,
          html: `<h2>¡Gracias por escribirnos, ${escapeHtml(data.nombre)}!</h2>
<p>Hemos recibido tu consulta y te responderemos en menos de 24 horas.</p>
<p>Mientras tanto, échale un vistazo a nuestra newsletter de ${escapeHtml(newsletter.etiqueta)}:</p>
<p><a href="${SITE_BASE}${newsletter.path}">${SITE_BASE}${newsletter.path}</a></p>`,
        });
      }
    }
  }
}

async function enviarColaboradorConfirmacion(data) {
  if (!RESEND_API_KEY || !esEmailValido(data.email)) return;
  const asuntoConfirmacion = '¡Gracias por querer colaborar con nosotros! · Bendito Lab';
  try {
    const { html, headers } = await newsletterParaEmail('/newsletter-colaboradores.html', data.email);
    await enviarEmailResend({ from: 'Bendito Lab <no-reply@benditolab.com>', to: data.email, subject: asuntoConfirmacion, html, headers });
  } catch (e) {
    console.error('No se pudo incrustar la newsletter de colaboradores, se envía con enlace:', e.message);
    await enviarEmailResend({
      from: 'Bendito Lab <no-reply@benditolab.com>',
      to: data.email,
      subject: asuntoConfirmacion,
      html: `<h2>¡Gracias por tu solicitud, ${escapeHtml(data.nombre)}!</h2>
<p>Hemos recibido tu solicitud para unirte al programa de colaboradores de Bendito Lab. Estamos revisando tu perfil y te contactaremos en breve.</p>
<p>Mientras tanto, aquí te contamos cómo funciona la colaboración:</p>
<p><a href="${SITE_BASE}/newsletter-colaboradores.html">${SITE_BASE}/newsletter-colaboradores.html</a></p>`,
    });
  }
}

// Confirmación al cliente que pide presupuesto desde el catálogo: la misma
// newsletter maquetada que ya se usa en contacto ("Hemos recibido tu
// solicitud…"), la de empresas para Bendito Lab y la de eventos para Dilo
// Bonito. La referencia SOL-XXXXXX que devuelve Bendito OS va en el asunto.
// Bendito OS ya no manda su propio email al cliente, así que este es el
// único que recibe.
async function enviarCotizacionConfirmacion(data, numero) {
  if (!RESEND_API_KEY || !esEmailValido(data.email)) return;
  const esEventos = data.servicio === 'Eventos';
  const newsletter = esEventos ? NEWSLETTER_POR_TIPO.eventos : NEWSLETTER_POR_TIPO.b2b;
  const asunto = 'Hemos recibido tu solicitud de presupuesto' + (numero ? ' (' + numero + ')' : '') + ' · Bendito Lab';
  const base = { from: 'Bendito Lab <no-reply@benditolab.com>', to: data.email, reply_to: 'contacto@benditolab.com', subject: asunto };
  try {
    const { html, headers } = await newsletterParaEmail(newsletter.path, data.email);
    await enviarEmailResend({ ...base, html, headers });
  } catch (e) {
    console.error('No se pudo incrustar la newsletter de ' + newsletter.etiqueta + ', se envía con enlace:', e.message);
    await enviarEmailResend({
      ...base,
      html: `<h2>¡Gracias, ${escapeHtml(data.nombre)}!</h2>
<p>Hemos recibido tu solicitud de presupuesto${numero ? ' (referencia <strong>' + escapeHtml(numero) + '</strong>)' : ''}. Te mandamos la propuesta por email en 24-48 horas.</p>
<p>Mientras tanto, échale un vistazo a esto:</p>
<p><a href="${SITE_BASE}${newsletter.path}">${SITE_BASE}${newsletter.path}</a></p>`,
    });
  }
}

// Aviso interno al negocio: además de quedar en Bendito OS y de saltar por
// Telegram, cada solicitud de presupuesto de la web llega por email a
// contacto@benditolab.com. Hasta ahora el formulario de presupuesto de cada
// artículo solo avisaba por Telegram: si el bot estaba caído o nadie miraba
// el chat, la solicitud pasaba desapercibida. Se manda con reply_to del
// cliente para poder contestarle directamente desde el email.
const EMAIL_AVISOS = 'contacto@benditolab.com';

async function enviarCotizacionAvisoEmail(data, numero) {
  if (!RESEND_API_KEY) throw new Error('RESEND_API_KEY no configurada en el servidor');

  const filas = [
    ['Referencia', numero],
    ['Nombre', data.nombre],
    ['Email', data.email],
    ['Teléfono', data.telefono],
    ['Servicio', data.servicio],
    ['Cantidad', data.cantidad],
    ['Técnica', data.tecnica],
    ['Artículo (id)', data.articulo_id],
    ['Detalles', data.mensaje],
    ['Newsletter', data.newsletter === true ? 'sí' : 'no'],
  ]
    .filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== '-')
    .map(([k, v]) => `<p><strong>${escapeHtml(k)}:</strong> ${escapeHtml(v)}</p>`)
    .join('');

  const emailPayload = {
    from: 'Bendito Lab <no-reply@benditolab.com>',
    to: EMAIL_AVISOS,
    subject: 'Nueva solicitud de presupuesto' + (numero ? ' (' + numero + ')' : '') +
      (data.nombre ? ' · ' + data.nombre : '') + ' · Web',
    html: `<h2>Nueva solicitud de presupuesto desde la web</h2>${filas}
<p style="margin-top:20px;"><a href="https://portal.benditolab.com">Abrir Bendito OS</a></p>`,
  };
  if (esEmailValido(data.email)) {
    emailPayload.reply_to = data.email;
  }

  await enviarEmailResend(emailPayload);
}

async function enviarColaboradorAOS(data) {
  const esFisico = FISICOS.includes(data.tipo);
  const notas = (esFisico ? [
    data.aforo && `Aforo: ${data.aforo}`,
    data.zona_stand && `Stand: ${data.zona_stand}`,
    valorUtil(data.medidas) && `Medidas: ${data.medidas}`,
    data.corriente && `Corriente: ${data.corriente}`,
    data.acceso && `Acceso: ${data.acceso}`,
    data.aparcamiento && `Parking: ${data.aparcamiento}`,
  ] : [
    data.eventos_anio && `Eventos/año: ${data.eventos_anio}`,
    data.forma_recomendacion && `Recomendación: ${data.forma_recomendacion}`,
    data.lista_proveedores && `Proveedores: ${data.lista_proveedores}`,
  ]).concat(valorUtil(data.observaciones))
    .filter(Boolean)
    .join(' | ');

  const payload = {
    nombre: data.nombre,
    email: data.email,
    espacio: data.espacio,
    telefono: data.telefono,
    tipo: data.tipo,
    zona: esFisico ? data.direccion : data.zona_trabajo,
    instagram: valorUtil(data.instagram) || undefined,
    web: valorUtil(data.web) || valorUtil(data.portfolio) || undefined,
    notas: notas || undefined,
  };

  const r = await fetch(OS_COLABORADOR_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!r.ok) {
    const detalle = await r.text().catch(() => '');
    throw new Error('Bendito OS respondió ' + r.status + ': ' + detalle);
  }
}

const ASUNTO_POR_TIPO = {
  eventos: 'Consulta de evento',
  b2b: 'Consulta de empresa',
  colaboradores: 'Quiero ser colaborador',
};

// Bendito OS exige asunto y mensaje, y solo guarda nombre, email, asunto
// (como servicio) y mensaje: teléfono, contacto preferido y tipo se
// perdían. El asunto va por defecto según el tipo si el visitante lo deja
// en blanco, y esos tres datos viajan estructurados al principio del
// mensaje para que queden en la ficha de OS sin migración.
async function enviarContactoAOS(data) {
  const tipo = valorUtil(data.tipo_contacto);
  const cabecera = [
    tipo && 'Tipo de consulta: ' + tipo,
    valorUtil(data.telefono) && 'Teléfono: ' + valorUtil(data.telefono),
    valorUtil(data.contacto_preferido) && 'Contacto preferido: ' + valorUtil(data.contacto_preferido),
    'Origen: web (formulario de contacto)',
  ].filter(Boolean).join('\n');
  const payload = {
    nombre: data.nombre,
    email: data.email,
    telefono: valorUtil(data.telefono) || undefined,
    contactoPreferido: valorUtil(data.contacto_preferido) || undefined,
    tipoContacto: tipo || undefined,
    asunto: valorUtil(data.asunto) || ASUNTO_POR_TIPO[tipo] || 'Consulta desde la web',
    mensaje: cabecera + '\n\n' + (valorUtil(data.mensaje) || 'Sin mensaje'),
    // Casilla opcional "quiero recibir novedades": OS solo guarda el
    // suscriptor si llega true (consentimiento expreso, LSSI art. 21).
    newsletter: data.newsletter === true,
  };

  const r = await fetch(OS_CONTACTO_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!r.ok) {
    const detalle = await r.text().catch(() => '');
    throw new Error('Bendito OS respondió ' + r.status + ': ' + detalle);
  }
}

// Si Bendito OS rechaza la ficha, no puede quedar solo en log: aviso por
// Telegram y email para que Silvia sepa que ese contacto no está en OS.
async function avisarFalloOS(data, e) {
  console.error('CRM sync failed:', e.message);
  try {
    await avisarTelegram('contacto', { ...data, aviso: '⚠️ NO entró en Bendito OS: ' + e.message });
  } catch (e2) {
    console.error('Telegram failed:', e2.message);
  }
  if (RESEND_API_KEY) {
    try {
      await enviarEmailResend({
        from: 'Bendito Lab <no-reply@benditolab.com>',
        to: EMAIL_AVISOS,
        subject: '⚠️ Contacto web que no entró en Bendito OS: ' + (data.nombre || ''),
        html: '<h2>Este contacto no se guardó en Bendito OS</h2>' +
          '<p><strong>Error:</strong> ' + escapeHtml(e.message) + '</p>' +
          '<p><strong>Nombre:</strong> ' + escapeHtml(data.nombre || '') + '</p>' +
          '<p><strong>Email:</strong> ' + escapeHtml(data.email || '') + '</p>' +
          '<p><strong>Teléfono:</strong> ' + escapeHtml(data.telefono || '') + '</p>' +
          '<p><strong>Mensaje:</strong> ' + escapeHtml(data.mensaje || '') + '</p>',
      });
    } catch (e2) {
      console.error('Aviso por email del fallo OS falló:', e2.message);
    }
  }
}

// Quien marca "quiero ser colaborador" en el formulario general también
// crea su perfil de colaborador pendiente en OS, no solo una ficha de
// contacto genérica. El endpoint solo exige nombre y email.
async function enviarColaboradorDesdeContacto(data) {
  await enviarColaboradorAOS({
    nombre: data.nombre,
    email: data.email,
    telefono: valorUtil(data.telefono) || undefined,
    tipo: 'Colaborador web',
    observaciones: [
      valorUtil(data.contacto_preferido) && 'Contacto preferido: ' + valorUtil(data.contacto_preferido),
      valorUtil(data.asunto) && 'Asunto: ' + valorUtil(data.asunto),
      valorUtil(data.mensaje),
    ].filter(Boolean).join(' | '),
  });
}

async function enviarCotizacionAOS(data) {
  const payload = {
    nombre: data.nombre,
    telefono: data.telefono,
    email: data.email,
    servicio: valorUtil(data.servicio) || undefined,
    mensaje: valorUtil(data.mensaje) || undefined,
    articulo_id: valorUtil(data.articulo_id) || undefined,
    cantidad: data.cantidad ? Number(data.cantidad) : undefined,
    // Estructurado para que "Crear presupuesto" en Bendito OS precargue la
    // línea (el mensaje ya lo lleva como texto).
    tecnica: valorUtil(data.tecnica) || undefined,
    newsletter: data.newsletter === true,
  };

  const r = await fetch(OS_COTIZACION_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!r.ok) {
    const detalle = await r.text().catch(() => '');
    throw new Error('Bendito OS respondió ' + r.status + ': ' + detalle);
  }
  // Bendito OS responde { success, data: { numero, estimacion } } (patrón
  // handleApiRoute). Se desenvuelve "data" para la pantalla de confirmación
  // del catálogo (referencia SOL-XXXXXX + precio estimado); antes se leía
  // numero/estimacion en el primer nivel y siempre llegaban undefined.
  const j = await r.json().catch(() => ({}));
  return (j && j.data) || {};
}

// Aviso por Telegram de cada lead nuevo (contacto, colaborador, cotizacion).
// Sin parse_mode a propósito: lo que escriben los visitantes (<, *, _, etc.)
// no puede romper el mensaje. Telegram limita a 4096 caracteres por mensaje.
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

const TITULO_TELEGRAM = {
  contacto: 'Nuevo contacto web',
  colaborador: 'Nueva solicitud de colaborador',
  cotizacion: 'Nueva solicitud de presupuesto',
};

async function avisarTelegram(type, data, numero) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  const filas = Object.entries(data || {})
    .filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== '-')
    .map(([k, v]) => k + ': ' + v)
    .join('\n');
  const texto = (TITULO_TELEGRAM[type] || 'Nuevo lead web')
    + (numero ? ' (' + numero + ')' : '') + '\n\n' + filas;
  const r = await fetch('https://api.telegram.org/bot' + TELEGRAM_BOT_TOKEN + '/sendMessage', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text: texto.slice(0, 4000) }),
  });
  if (!r.ok) {
    const detalle = await r.text().catch(() => '');
    throw new Error('Telegram respondió ' + r.status + ': ' + detalle);
  }
}


// Refactorizado con handleApiRoute
// NOTA: se responde con res.json({ok,...}) directo en vez de sendJSON/
// sendError (que envuelven en {success,data}/{success,error}) porque TODOS
// los clientes de este endpoint (contacto-2.js, contact-module.js,
// pages-module.js, index-1.js, catalogo-comun.js/catalogo-module.js para
// upload-logo) leen d.ok/d.error directamente — con sendJSON, d.ok siempre
// era undefined y el formulario mostraba "Error al enviar" incluso cuando
// el email se enviaba correctamente.
const { handleApiRoute } = require('../lib/common');

module.exports = handleApiRoute(
  async (req, res) => {
    if (!(await dentroDelLimite('contact:' + ipDesdeRequest(req), 8, 15 * 60 * 1000))) {
      return res.status(429).json({ ok: false, error: 'Demasiadas solicitudes, inténtalo más tarde' });
    }

    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch { body = {}; }
    }

    const type = body && body.type;
    if (!type || !['contacto', 'colaborador', 'cotizacion', 'upload-logo'].includes(type)) {
      return res.status(400).json({ ok: false, error: 'Invalid type' });
    }

    // "upload-logo" no es un lead: responde directo en el formato {ok,url}
    // que ya esperan los clientes (subirLogoPresupuesto en catalogo-comun.js
    // y catalogo-module.js), no el {success,data} de sendJSON.
    if (type === 'upload-logo') {
      try {
        const url = await subirLogoPresupuesto(body.dataUrl);
        return res.status(200).json({ ok: true, url });
      } catch (e) {
        return res.status(400).json({ ok: false, error: e.message });
      }
    }

    // Todos los formularios (contacto-2.js/contact-module.js, catalogo-comun.js
    // /catalogo-module.js) envían los campos del lead anidados en "data",
    // no sueltos en el body — body.type/website van fuera. Antes se pasaba
    // "body" entero a enviarContactoEmail/enviarColaboradorAOS/etc., así que
    // todos los campos (nombre, email, ...) salían undefined: el aviso a
    // contacto@benditolab.com llegaba como "Nuevo contacto web: undefined",
    // el email de confirmación al visitante nunca se enviaba (email inválido)
    // y la sincronización con Bendito OS también recibía datos vacíos.
    const data = body && body.data && typeof body.data === 'object' ? body.data : body;

    let resultadoCotizacion = null;
    try {
      if (type === 'colaborador') {
        await enviarColaboradorAOS(data);
      } else if (type === 'cotizacion') {
        resultadoCotizacion = await enviarCotizacionAOS(data);
      } else {
        // Primero OS y después email: si Resend falla, la ficha ya está
        // guardada y no depende solo de Telegram.
        try {
          await enviarContactoAOS(data);
          if (valorUtil(data.tipo_contacto) === 'colaboradores') {
            await enviarColaboradorDesdeContacto(data);
          }
        } catch (e) {
          await avisarFalloOS(data, e);
        }
        await enviarContactoEmail(data);
      }
    } catch (e) {
      console.error('Error processing form:', e.message);
      // Aunque falle el email o Bendito OS, el lead no se pierde: llega a Telegram
      // y, si es una solicitud de presupuesto, también al email de avisos.
      try {
        await avisarTelegram(type, data);
      } catch (e2) {
        console.error('Telegram failed:', e2.message);
      }
      if (type === 'cotizacion') {
        try {
          await enviarCotizacionAvisoEmail(data);
        } catch (e2) {
          console.error('Aviso por email del presupuesto falló:', e2.message);
        }
      }
      return res.status(502).json({ ok: false, error: 'Failed to send. Email: contacto@benditolab.com' });
    }

    // Non-blocking: aviso por Telegram
    try {
      await avisarTelegram(type, data, resultadoCotizacion && resultadoCotizacion.numero);
    } catch (e) {
      console.error('Telegram failed:', e.message);
    }

    // Non-blocking: confirmation
    if (type === 'cotizacion') {
      // Aviso interno (contacto@benditolab.com) antes que la confirmación al
      // cliente: si lo segundo fallara, el equipo ya tiene la solicitud.
      try {
        await enviarCotizacionAvisoEmail(data, resultadoCotizacion && resultadoCotizacion.numero);
      } catch (e) {
        console.error('Aviso por email del presupuesto falló:', e.message);
      }
      try {
        await enviarCotizacionConfirmacion(data, resultadoCotizacion && resultadoCotizacion.numero);
      } catch (e) {
        console.error('Confirmation email failed:', e.message);
      }
    }
    if (type === 'colaborador') {
      try {
        await enviarColaboradorConfirmacion(data);
      } catch (e) {
        console.error('Confirmation email failed:', e.message);
      }
    }

    res.status(200).json({
      ok: true,
      numero: resultadoCotizacion?.numero || undefined,
      estimacion: resultadoCotizacion?.estimacion || undefined
    });
  },
  {
    allowedMethods: ['POST'],
    requiresAuth: false,
    logging: true
  }
);
