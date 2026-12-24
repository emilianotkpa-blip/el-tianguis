import { forwardRef } from "react"

// Contraseña para firmar algo en el momento (corte, apertura, recepción).
// No es un login: el navegador no debe rellenarla con la contraseña guardada
// ni meter el correo del login en otro campo de la pantalla (antes llegaba al
// buscador de arriba). "new-password" evita que la rellene, y el campo de
// usuario oculto le da al navegador dónde poner el usuario si aun así lo hace.
const CampoFirma = forwardRef(function CampoFirma({ value, onChange, quien = "", className = "input", ...resto }, ref) {
  return (
    <>
      <input type="text" className="campo-firma-usuario" autoComplete="username" name="firma-usuario"
        value={quien} readOnly tabIndex={-1} aria-hidden="true" />
      <input ref={ref} type="password" className={className} autoComplete="new-password" name="firma-contrasena"
        data-lpignore="true" data-1p-ignore="true" data-form-type="other"
        value={value} onChange={onChange} {...resto} />
    </>
  )
})

export default CampoFirma
