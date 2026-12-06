// Entrar con huella en ESTE aparato.
//
// Es un candado de la app, como el de WhatsApp: la sesión queda guardada en
// el teléfono y para usarla el teléfono pide la huella (o la cara, o el PIN
// del teléfono, lo que tenga configurado). La huella la comprueba el
// teléfono, no el servidor; el servidor sigue pidiendo una sesión válida y
// revisa en cada renovación que la cuenta siga activa en Equipo.
//
// Una sola cuenta por aparato: si otra persona entra con su correo aquí, la
// huella anterior se olvida. En un aparato compartido, cualquier huella
// registrada en él abre la app, así que no se guardan varias personas.
//
// Lo que se guarda (localStorage, "elt_huella"):
//   { credId, email, name, refresh, creada }
// `refresh` es el token para pedir una sesión nueva. Supabase lo cambia en
// cada renovación y el viejo deja de servir, así que este es el ÚNICO lugar
// del que se lee mientras la huella esté activa: si cada pestaña usara su
// propia copia, una renovaría con un token ya gastado y Supabase cerraría
// todas las sesiones de esa cuenta.

const LLAVE = "elt_huella"

const leer = () => {
  try { return JSON.parse(localStorage.getItem(LLAVE)) } catch { return null }
}
const escribir = (v) => {
  try { localStorage.setItem(LLAVE, JSON.stringify(v)) } catch {}
}

export const huellaGuardada = () => {
  const h = leer()
  return h?.credId && h?.email && h?.refresh ? h : null
}

export function olvidarHuella() {
  try { localStorage.removeItem(LLAVE) } catch {}
}

// ¿Este aparato puede pedir huella/cara/PIN? Hace falta https (o localhost)
// y un lector propio del aparato, no una llave USB.
export async function huellaDisponible() {
  try {
    if (!window.isSecureContext || !window.PublicKeyCredential) return false
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
  } catch { return false }
}

// ── Token para renovar la sesión ───────────────────────
// Con huella activa para esta cuenta, el token vive en la huella (compartido
// entre pestañas); si no, en la sesión de la pestaña, como antes.
export function leerRefresh() {
  const h = huellaGuardada()
  const email = usuarioDeLaPestana()?.email?.toLowerCase()
  if (h && email && h.email === email) return h.refresh
  return sessionStorage.getItem("elt_refresh")
}

export function guardarRefresh(refresh, email) {
  if (!refresh) return
  sessionStorage.setItem("elt_refresh", refresh)
  const h = huellaGuardada()
  const quien = (email ?? usuarioDeLaPestana()?.email ?? "").toLowerCase()
  if (h && quien && h.email === quien) escribir({ ...h, refresh })
}

function usuarioDeLaPestana() {
  try { return JSON.parse(sessionStorage.getItem("elt_user")) } catch { return null }
}

// ── Bytes ↔ texto ──────────────────────────────────────
const aB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
const deB64 = (s) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/"))
  return Uint8Array.from(b, c => c.charCodeAt(0))
}
const azar = (n) => crypto.getRandomValues(new Uint8Array(n))

// Bandera "el usuario se verificó" (huella/cara/PIN) en authenticatorData.
// Sin ella, el aparato solo comprobó que hay alguien enfrente, y eso no basta.
const verificoAlUsuario = (authData) => (new Uint8Array(authData)[32] & 0x04) !== 0

// Registra la huella para la cuenta que acaba de entrar. `refresh` es el
// token de su sesión actual.
export async function activarHuella({ email, name, refresh }) {
  const correo = String(email ?? "").toLowerCase()
  if (!correo || !refresh) throw new Error("Primero entra con tu correo y contraseña")
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: azar(32),
      rp: { name: "El Tianguis" },
      user: { id: azar(16), name: correo, displayName: name || correo },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: {
        authenticatorAttachment: "platform",
        userVerification: "required",
        residentKey: "discouraged",
      },
      attestation: "none",
      timeout: 60000,
    },
  })
  if (!cred) throw new Error("No se pudo activar la huella")
  escribir({ credId: aB64(cred.rawId), email: correo, name: name || correo, refresh, creada: Date.now() })
}

// Pide la huella. Devuelve el token para renovar la sesión, o lanza un error:
// err.cancelado = true si la persona cerró el aviso del teléfono.
export async function pedirHuella() {
  const h = huellaGuardada()
  if (!h) throw new Error("No hay huella guardada en este aparato")
  let r
  try {
    r = await navigator.credentials.get({
      publicKey: {
        challenge: azar(32),
        allowCredentials: [{ type: "public-key", id: deB64(h.credId), transports: ["internal"] }],
        userVerification: "required",
        timeout: 60000,
      },
    })
  } catch (err) {
    const e = new Error("No se leyó la huella")
    e.cancelado = err?.name === "NotAllowedError" || err?.name === "AbortError"
    throw e
  }
  if (!r || !verificoAlUsuario(r.response.authenticatorData)) {
    throw new Error("El teléfono no confirmó tu huella")
  }
  return h.refresh
}
