import { useState, useRef, useEffect } from "react"
import RecepcionFoto from "../components/RecepcionFoto"
import Icon from "../components/Icon"
import { aplicarPropuestaIA } from "../api"
import { fmtMoney } from "../utils"

const WELCOME = "¡Hola! Soy **Tianguis IA**. Veo el catálogo con las existencias de cada sucursal, las ventas del día y del mes, los pedidos en curso y quién está en el equipo.\n\nTambién puedo **cambiar productos** por ti: nombre, código de barras, piezas y precios. Pídemelo o pégame una lista de precios; te enseño los cambios y tú los confirmas."

// Ejemplos para arrancar. Van aparte del mensaje y se pulsan: si no se dice
// qué sabe, la gente pregunta cualquier cosa, se topa con un "no tengo acceso"
// y no vuelve. Desaparecen en cuanto la conversación empieza.
const SUGERENCIAS = [
  "¿Cuántas cajas de bolsas poliseda quedan en bodega?",
  "¿Qué se agotó en las dos tiendas?",
  "¿Cuánto llevamos vendido hoy?",
  "¿Qué pedidos están en camino?",
  "Ponle el código 7501234567890 a la caja de 7x7 lisa negra",
]

// El modelo responde en markdown. Se interpreta a JSX (nunca a HTML crudo:
// el texto viene de fuera, así que no se inyecta al DOM sin pasar por React).
function renderInline(texto, prefijo = "") {
  const partes = []
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g
  let ultimo = 0, m, i = 0
  while ((m = re.exec(texto)) !== null) {
    if (m.index > ultimo) partes.push(texto.slice(ultimo, m.index))
    const t = m[0]
    partes.push(t.startsWith("**")
      ? <strong key={prefijo + i}>{t.slice(2, -2)}</strong>
      : <code key={prefijo + i} className="ia-code">{t.slice(1, -1)}</code>)
    ultimo = m.index + t.length
    i++
  }
  if (ultimo < texto.length) partes.push(texto.slice(ultimo))
  return partes
}

function renderMarkdown(contenido) {
  const bloques = []
  let lista = null
  contenido.split("\n").forEach((linea) => {
    const item = linea.match(/^\s*(?:[-•*]|\d+\.)\s+(.*)$/)
    if (item) {
      if (!lista) { lista = []; bloques.push({ tipo: "ul", items: lista }) }
      lista.push(item[1])
      return
    }
    lista = null
    if (linea.trim() === "") bloques.push({ tipo: "gap" })
    else bloques.push({ tipo: "p", texto: linea })
  })
  return bloques.map((b, i) => {
    if (b.tipo === "ul") return (
      <ul key={i} className="ia-list">
        {b.items.map((it, j) => <li key={j}>{renderInline(it, `${i}-${j}-`)}</li>)}
      </ul>
    )
    if (b.tipo === "gap") return <div key={i} className="ia-gap" />
    return <p key={i} className="ia-p">{renderInline(b.texto, `${i}-`)}</p>
  })
}

// Tarjeta con los cambios que propone la IA: nada se guarda hasta que la
// persona presiona "Confirmar cambios".
function PropuestaCard({ prop, onEstado }) {
  const [ocupado, setOcupado] = useState(false)
  const valor = (l, v) => l.dinero ? fmtMoney(v) : String(v ?? "—")
  const confirmar = async () => {
    setOcupado(true)
    try {
      const r = await aplicarPropuestaIA(prop.id)
      onEstado(r.errores?.length ? { estado: "parcial", errores: r.errores, hechos: r.hechos } : { estado: "aplicada", hechos: r.hechos })
    } catch (err) {
      onEstado({ estado: "error", errores: [err.message] })
    } finally { setOcupado(false) }
  }
  const totalLineas = prop.productos.reduce((s, p) => s + p.lineas.length, 0)
  return (
    <div className={`ia-prop ${prop.estado ?? "pendiente"}`}>
      <div className="ia-prop-head">
        <span className="ia-prop-ico"><Icon name="edit" size={13} /></span>
        <div>
          <div className="ia-prop-tit">{prop.resumen || "Cambios al catálogo"}</div>
          <div className="ia-prop-sub">{prop.productos.length} producto{prop.productos.length === 1 ? "" : "s"} · {totalLineas} cambio{totalLineas === 1 ? "" : "s"}</div>
        </div>
      </div>
      <div className="ia-prop-lista">
        {prop.productos.map(p => (
          <div key={p.codigo} className="ia-prop-prod">
            <div className="ia-prop-nombre"><span className="mono">{String(p.codigo).padStart(4, "0")}</span> {p.nombre}</div>
            {p.lineas.map((l, i) => (
              <div key={i} className="ia-prop-linea">
                <span className="ia-prop-campo">{l.campo}</span>
                <span className="ia-prop-antes">{valor(l, l.antes)}</span>
                <Icon name="chevronRight" size={11} />
                <span className="ia-prop-despues">{valor(l, l.despues)}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
      {prop.avisos?.length > 0 && (
        <div className="ia-prop-avisos">
          {prop.avisos.map((a, i) => <div key={i}><Icon name="alert" size={11} /> {a}</div>)}
        </div>
      )}
      {(!prop.estado || prop.estado === "pendiente") && (
        <div className="ia-prop-acciones">
          <button className="btn btn-default btn-sm" disabled={ocupado} onClick={() => onEstado({ estado: "cancelada" })}>Cancelar</button>
          <button className="btn btn-wine btn-sm" disabled={ocupado} onClick={confirmar}>
            <Icon name="check" size={13} /> {ocupado ? "Guardando…" : "Confirmar cambios"}
          </button>
        </div>
      )}
      {prop.estado === "aplicada" && <div className="ia-prop-fin ok"><Icon name="check" size={13} /> Listo: se guardaron los cambios. Los precios ya salen con la nubecita en Ventas.</div>}
      {prop.estado === "cancelada" && <div className="ia-prop-fin">Cancelada: no se cambió nada.</div>}
      {(prop.estado === "parcial" || prop.estado === "error") && (
        <div className="ia-prop-fin mal">
          {prop.hechos?.length ? `Se guardaron ${prop.hechos.length}; ` : ""}no se pudo con:
          {prop.errores?.map((e, i) => <div key={i}>· {e}</div>)}
        </div>
      )}
    </div>
  )
}

// Lo que se le cuenta al modelo de cada tarjeta, para que sepa en qué quedó.
const ESTADO_PROP = { aplicada: "el usuario la CONFIRMÓ y ya está guardado en el sistema", cancelada: "el usuario la canceló, no se cambió nada", parcial: "se guardó en parte", error: "falló al guardar, no se cambió" }
const notaPropuestas = (m) => (m.propuestas ?? []).map(p =>
  `\n[Propuesta "${p.resumen}": ${ESTADO_PROP[p.estado] ?? "esperando que el usuario confirme"}. Cambios: ${p.productos.map(x => `${x.nombre} (${x.codigo}): ${x.lineas.map(l => `${l.campo} ${l.antes} → ${l.despues}`).join("; ")}`).join(" | ")}${p.errores?.length ? `. Errores: ${p.errores.join("; ")}` : ""}]`).join("")

function Message({ msg, isStreaming, onPropuesta }) {
  return (
    <div className={`ia-msg ${msg.role}`}>
      {msg.role === "assistant" && (
        <div className="ia-avatar">
          <Icon name="sparkle" size={13} />
        </div>
      )}
      <div className="ia-bubble">
        {msg.content
          ? renderMarkdown(msg.content)
          : isStreaming
            ? <span className="ia-typing"><span /><span /><span />{msg.estado && <em className="ia-estado">{msg.estado}</em>}</span>
            : null}
        {msg.propuestas?.map((p, i) => <PropuestaCard key={p.id} prop={p} onEstado={(cambio) => onPropuesta(i, cambio)} />)}
      </div>
    </div>
  )
}

export default function TianguisIAPage({ addToast }) {
  const [fotoAbierta, setFotoAbierta] = useState(false)   // recepción de mercancía con foto
  const [messages, setMessages] = useState([
    { role: "assistant", content: WELCOME },
  ])
  const [input, setInput] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const bottomRef = useRef(null)
  const inputRef = useRef(null)
  // En un teléfono, "Enter para enviar" no significa nada y encima no cabía:
  // el texto del campo quedaba cortado a media frase.
  const [anchoDeTelefono, setAnchoDeTelefono] = useState(
    () => typeof window !== "undefined" && window.innerWidth <= 560
  )
  useEffect(() => {
    const medir = () => setAnchoDeTelefono(window.innerWidth <= 560)
    window.addEventListener("resize", medir)
    return () => window.removeEventListener("resize", medir)
  }, [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" })
  }, [messages])

  // Acepta el texto ya hecho (de un botón de ejemplo) o lo toma del cuadro.
  // Pasar por setInput y luego leerlo no sirve: el estado aún no se actualiza.
  const send = async (textoDirecto) => {
    const text = String(textoDirecto ?? input).trim()
    if (!text || loading) return

    setInput("")
    setError(null)

    const history = [...messages, { role: "user", content: text }]
    setMessages(history)
    setLoading(true)

    setMessages((m) => [...m, { role: "assistant", content: "" }])

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // La respuesta llega en streaming, así que no pasa por apiFetch:
          // la sesión se manda a mano.
          Authorization: `Bearer ${sessionStorage.getItem("elt_token") ?? ""}`,
        },
        body: JSON.stringify({
          messages: history
            .filter((m) => m.content || m.propuestas?.length)
            .map((m) => ({ role: m.role, content: (m.content || "") + notaPropuestas(m) })),
          productos: history.flatMap((m) => (m.propuestas ?? []).flatMap((p) => p.productos.map((x) => x.codigo))),
        }),
      })

      if (!res.ok) throw new Error(`Error del servidor: ${res.status}`)

      const reader = res.body.getReader()
      const decoder = new TextDecoder()

      // Un evento puede llegar partido entre dos lecturas (una propuesta
      // larga, sobre todo): se guarda el pedazo hasta que llega completo.
      let resto = ""
      const ultimo = (fn) => setMessages((m) => [...m.slice(0, -1), fn(m[m.length - 1])])
      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        resto += decoder.decode(value, { stream: true })
        const lines = resto.split("\n")
        resto = lines.pop()
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue
          const payload = line.slice(6)
          if (payload === "[DONE]") continue
          const ev = JSON.parse(payload)
          if (ev.error) throw new Error(ev.error)
          if (ev.text) ultimo(last => ({ ...last, content: last.content + ev.text, estado: null }))
          if (ev.estado) ultimo(last => ({ ...last, estado: ev.estado }))
          if (ev.propuesta) ultimo(last => ({ ...last, estado: null, propuestas: [...(last.propuestas ?? []), { ...ev.propuesta, estado: "pendiente" }] }))
        }
      }
    } catch (err) {
      setMessages((m) => m.slice(0, -1))
      setError(err.message.includes("ANTHROPIC_API_KEY")
        ? "Falta configurar el API key. Agrega tu clave en el archivo .env y reinicia el servidor."
        : err.message.includes("fetch") || err.message.includes("servidor")
          ? "No se pudo conectar al servidor proxy. ¿Está corriendo npm run dev?"
          : err.message)
    } finally {
      setLoading(false)
      inputRef.current?.focus()
    }
  }

  // El campo crece con el texto: así cabe una lista pegada de Excel.
  useEffect(() => {
    const t = inputRef.current
    if (!t) return
    t.style.height = "auto"
    t.style.height = Math.min(t.scrollHeight, 180) + "px"
  }, [input])

  const cambiarPropuesta = (iMsg) => (iProp, cambio) =>
    setMessages((m) => m.map((msg, i) => i !== iMsg ? msg : {
      ...msg, propuestas: msg.propuestas.map((p, j) => j === iProp ? { ...p, ...cambio } : p),
    }))

  const handleKey = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      send()
    }
  }

  const reset = () => {
    setMessages([{ role: "assistant", content: WELCOME }])
    setError(null)
    inputRef.current?.focus()
  }

  return (
    <div className="page ia-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">
            Tianguis <span className="gold">IA</span>
          </h1>
          <p className="page-subtitle">
            Asistente inteligente · Pregunta sobre inventario, ventas, pedidos y operación
          </p>
        </div>
        <div className="page-actions">
          <button className="btn btn-default btn-sm" onClick={reset}>
            <Icon name="refresh" size={13} /> Nueva conversación
          </button>
        </div>
      </div>

      <div className="ia-shell">
        <div className="ia-messages">
          {messages.map((m, i) => (
            <Message
              key={i}
              msg={m}
              isStreaming={loading && i === messages.length - 1}
              onPropuesta={cambiarPropuesta(i)}
            />
          ))}

          {messages.length === 1 && !loading && (
            <div className="ia-sugerencias">
              {SUGERENCIAS.map(q => (
                <button key={q} className="ia-sugerencia" onClick={() => send(q)}>
                  {q}
                </button>
              ))}
            </div>
          )}

          {error && (
            <div className="ia-error">
              <Icon name="alert" size={14} />
              <span>{error}</span>
            </div>
          )}

          <div ref={bottomRef} />
        </div>

        <div className="ia-input-bar">
          <button className="btn btn-default ia-foto" onClick={() => setFotoAbierta(true)} disabled={loading}
            title="Recibir mercancía: toma foto a la nota del proveedor y se captura sola">
            <Icon name="camera" size={16} />
          </button>
          <textarea
            ref={inputRef}
            className="ia-input"
            placeholder={anchoDeTelefono ? "Escribe o pega una lista…" : "Pregunta, pide un cambio o pega una lista de precios… (Enter envía · Shift+Enter nueva línea)"}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKey}
            rows={1}
            disabled={loading}
          />
          <button
            className="btn btn-wine"
            onClick={() => send()}
            disabled={!input.trim() || loading}
            title="Enviar"
          >
            <Icon name="chevronRight" size={16} />
          </button>
        </div>
        <RecepcionFoto open={fotoAbierta} onClose={() => setFotoAbierta(false)} addToast={addToast} sucursal="bodega"
          onListo={(r) => setMessages(m => [...m, { role: "assistant", content: `Listo: recepción **${r.folio}** cargada a Bodega con ${r.hechos.filter(h => h.ok).length} productos.${r.hechos.some(h => h.nuevo) ? " Los productos nuevos quedaron sin precio de venta: pónselo en Productos." : ""}` }])} />
      </div>
    </div>
  )
}
