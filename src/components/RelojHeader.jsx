import { useEffect, useState } from "react"

// Fecha y hora arriba del panel: en pantalla completa la barra de Windows (o
// la del teléfono) no se ve, y salir solo para ver la hora estorba en caja.
// Siempre la hora del negocio, aunque el equipo tenga otra zona configurada.
const TZ = "America/Merida"
const fmtFecha = new Intl.DateTimeFormat("es-MX", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" })
const fmtHora  = new Intl.DateTimeFormat("es-MX", { timeZone: TZ, hour: "numeric", minute: "2-digit", hour12: true })
const fmtLargo = new Intl.DateTimeFormat("es-MX", { timeZone: TZ, dateStyle: "full", timeStyle: "short" })

export default function RelojHeader() {
  const [ahora, setAhora] = useState(() => new Date())
  useEffect(() => {
    // Se alinea al cambio de minuto y luego avanza de minuto en minuto
    let intervalo
    const arranque = setTimeout(() => {
      setAhora(new Date())
      intervalo = setInterval(() => setAhora(new Date()), 60000)
    }, 60000 - (Date.now() % 60000) + 50)
    // Al volver a la pestaña (o despertar la tablet) se pone al día de inmediato
    const alVolver = () => { if (!document.hidden) setAhora(new Date()) }
    document.addEventListener("visibilitychange", alVolver)
    return () => { clearTimeout(arranque); clearInterval(intervalo); document.removeEventListener("visibilitychange", alVolver) }
  }, [])

  const fecha = fmtFecha.format(ahora).replace(/\./g, "")
  const hora  = fmtHora.format(ahora).replace(/\s?a\.?\s?m\.?/i, " a. m.").replace(/\s?p\.?\s?m\.?/i, " p. m.")
  return (
    <time className="header-reloj" dateTime={ahora.toISOString()} title={fmtLargo.format(ahora)}>
      <span className="reloj-fecha">{fecha}</span>
      <span className="reloj-hora">{hora}</span>
    </time>
  )
}
