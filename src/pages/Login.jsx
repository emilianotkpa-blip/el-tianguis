import { useState, useEffect, useRef } from "react"
import Icon from "../components/Icon"
import LogoAnimado from "../components/LogoAnimado"
import { postLogin, entrarConToken } from "../api"
import { huellaGuardada, huellaDisponible, activarHuella, pedirHuella, olvidarHuella, guardarRefresh } from "../huella"

// "Ahora no" a la huella: se recuerda por correo para no preguntar cada vez
// (se puede activar luego en Mi perfil)
const NO_HUELLA = "elt_huella_no"
const yaDijoQueNo = (correo) => { try { return localStorage.getItem(NO_HUELLA) === correo } catch { return false } }
const decirQueNo  = (correo) => { try { localStorage.setItem(NO_HUELLA, correo) } catch {} }
import logoSvg from "../assets/logo.svg"

// Una sola tarjeta al centro y nada más. Antes había un panel con cifras del
// negocio (sucursales, productos, ventas del mes) a la vista de cualquiera
// que abriera la página sin haber entrado.
export default function Login({ onLogin }) {
  const guardada = huellaGuardada()
  // "huella": desbloquear la cuenta guardada · "form": correo y contraseña ·
  // "ofrecer": ya entró con contraseña y se le ofrece activar la huella
  const [modo, setModo]         = useState(guardada ? "huella" : "form")
  const [pendiente, setPendiente] = useState(null)   // usuario que espera la respuesta a "¿activar huella?"
  const autoPedida = useRef(false)
  const [email, setEmail]       = useState(guardada?.email ?? "")
  const [password, setPassword] = useState("")
  const [showPwd, setShowPwd]   = useState(false)
  const [error, setError]       = useState("")
  const [loading, setLoading]   = useState(false)
  const [touched, setTouched]   = useState({ email: false, password: false })

  const isEmailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  const isPwdValid   = password.length >= 6

  const handleSubmit = async (e) => {
    e.preventDefault()
    setTouched({ email: true, password: true })
    if (!isEmailValid || !isPwdValid) {
      setError("Verifica que el correo y la contraseña sean correctos.")
      return
    }
    setError("")
    setLoading(true)
    try {
      const correo = email.trim().toLowerCase()
      const result = await postLogin({ email: correo, password })
      sessionStorage.setItem("elt_token", result.token)
      sessionStorage.setItem("elt_user", JSON.stringify(result.user))
      // Una cuenta por aparato: si entra otra persona, la huella de la
      // anterior se olvida. Si es la misma, su huella sigue y toma la sesión nueva.
      const h = huellaGuardada()
      if (h && h.email !== correo) olvidarHuella()
      guardarRefresh(result.refresh_token, correo)

      if (!huellaGuardada() && result.refresh_token && !yaDijoQueNo(correo) && await huellaDisponible()) {
        setPendiente(result.user)
        setModo("ofrecer")
        return
      }
      onLogin(result.user)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  // ── Entrar con huella ──────────────────────────────────
  const desbloquear = async () => {
    const h = huellaGuardada()
    if (!h) { setModo("form"); return }
    setError("")
    setLoading(true)
    try {
      const refresh = await pedirHuella()
      const d = await entrarConToken(refresh)
      // Lo primero: guardar el token nuevo. El que se acaba de usar ya no sirve.
      guardarRefresh(d.refresh_token, h.email)
      if (!d.user) throw new Error("No se pudo cargar tu cuenta. Intenta de nuevo.")
      sessionStorage.setItem("elt_token", d.token)
      sessionStorage.setItem("elt_user", JSON.stringify(d.user))
      onLogin(d.user)
    } catch (err) {
      if (err.cancelado) { setError(""); return }
      if (err.status === 401 || err.status === 403) {
        // La sesión guardada ya no sirve (venció, la cerraron o dieron de baja
        // la cuenta): se olvida y se pide la contraseña
        olvidarHuella()
        setModo("form")
        setError(err.status === 403 ? err.message
          : "Tu sesión guardada venció. Entra con tu contraseña y vuelve a activar la huella.")
        return
      }
      setError(err.message === "Failed to fetch" ? "Sin conexión. Revisa el internet e intenta de nuevo." : err.message)
    } finally {
      setLoading(false)
    }
  }

  // Al abrir la app con huella guardada, se pide de una vez. No después de
  // "Cerrar sesión": ahí la persona quiere salir, no que le pidan la huella.
  useEffect(() => {
    if (modo !== "huella" || autoPedida.current) return
    autoPedida.current = true
    let salio = false
    try { salio = sessionStorage.getItem("elt_salio") === "1"; sessionStorage.removeItem("elt_salio") } catch {}
    if (!salio) desbloquear()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const activarYEntrar = async () => {
    setError("")
    setLoading(true)
    try {
      await activarHuella({ email: pendiente.email, name: pendiente.name, refresh: sessionStorage.getItem("elt_refresh") })
      onLogin(pendiente)
    } catch (err) {
      setLoading(false)
      setError(err.name === "NotAllowedError"
        ? "No se activó. Puedes hacerlo después desde Mi perfil."
        : (err.message || "No se pudo activar la huella"))
    }
  }

  if (modo === "huella" || modo === "ofrecer") {
    const nombre = modo === "huella" ? (guardada?.name ?? email) : (pendiente?.name ?? "")
    return (
      <div className="login-shell">
        <img src={logoSvg} alt="" aria-hidden="true" className="login-fondo" />
        <div className="login-velo" aria-hidden="true" />
        <main className="login-card login-huella">
          <div className="login-logo">
            <LogoAnimado size={110} animar={false} />
          </div>
          {modo === "huella" ? (
            <>
              <h2>Hola, {String(nombre).split(" ")[0]}</h2>
              <p className="lh-texto">Usa tu huella para entrar.</p>
            </>
          ) : (
            <>
              <h2>¿Entrar con huella la próxima vez?</h2>
              <p className="lh-texto">
                Así no tendrás que escribir tu contraseña en este teléfono.
                Solo para el tuyo: en un aparato compartido, cualquiera con su huella registrada ahí podría entrar como tú.
              </p>
            </>
          )}

          {error && (
            <div className="login-error">
              <Icon name="alert" size={14} /> &nbsp; {error}
            </div>
          )}

          <button
            type="button"
            className="lh-boton"
            onClick={modo === "huella" ? desbloquear : activarYEntrar}
            disabled={loading}
          >
            <Icon name="fingerprint" size={34} />
            <span>{loading ? "Esperando la huella…" : modo === "huella" ? "Entrar con huella" : "Activar huella"}</span>
          </button>

          {modo === "huella" ? (
            <button type="button" className="lh-enlace" onClick={() => { setError(""); setModo("form") }}>
              Usar correo y contraseña
            </button>
          ) : (
            <button type="button" className="lh-enlace" disabled={loading}
              onClick={() => { decirQueNo(pendiente.email); onLogin(pendiente) }}>
              Ahora no
            </button>
          )}
        </main>
      </div>
    )
  }

  return (
    <div className="login-shell">
      {/* El propio logo, muy ampliado y desenfocado: pone el color de la marca
          sin decir nada ni competir con el formulario */}
      <img src={logoSvg} alt="" aria-hidden="true" className="login-fondo" />
      <div className="login-velo" aria-hidden="true" />

      <main className="login-card">
        <div className="login-logo">
          <LogoAnimado size={150} animar={false} />
        </div>
        <h2>Iniciar sesión</h2>

        <form className="login-form" onSubmit={handleSubmit} noValidate>
          {error && (
            <div className="login-error">
              <Icon name="alert" size={14} /> &nbsp; {error}
            </div>
          )}

          <div className="field">
            <label htmlFor="email">Correo electrónico</label>
            <input
              id="email"
              type="email"
              autoComplete="email"
              placeholder="tucorreo@eltianguis.mx"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onBlur={() => setTouched((t) => ({ ...t, email: true }))}
              className={touched.email && !isEmailValid ? "invalid" : ""}
            />
          </div>

          <div className="field">
            <label htmlFor="password">Contraseña</label>
            <div style={{ position: "relative" }}>
              <input
                id="password"
                type={showPwd ? "text" : "password"}
                autoComplete="current-password"
                placeholder="••••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onBlur={() => setTouched((t) => ({ ...t, password: true }))}
                className={touched.password && !isPwdValid ? "invalid" : ""}
                style={{ width: "100%", paddingRight: 40 }}
              />
              <button
                type="button"
                onClick={() => setShowPwd(!showPwd)}
                style={{
                  position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)",
                  background: "transparent", border: 0, color: "var(--text-muted)",
                  width: 28, height: 28, borderRadius: 4, display: "grid", placeItems: "center"
                }}
                aria-label={showPwd ? "Ocultar contraseña" : "Mostrar contraseña"}
              >
                <Icon name={showPwd ? "eyeOff" : "eye"} size={15} />
              </button>
            </div>
          </div>

          <button type="submit" className="btn-primary" disabled={loading}>
            {loading ? "Verificando…" : "Ingresar"}
          </button>
          {huellaGuardada() && (
            <button type="button" className="lh-enlace" onClick={() => { setError(""); setModo("huella") }}>
              <Icon name="fingerprint" size={14} /> Entrar con huella
            </button>
          )}
        </form>
      </main>
    </div>
  )
}
