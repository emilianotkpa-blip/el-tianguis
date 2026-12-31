import { createPortal } from "react-dom"
import ProductosPage from "../pages/Productos"

// La ventana de editar producto de Productos, abierta encima de Ventas o de
// Venta rápida. La nota no se toca: al cerrar se regresa a ella tal cual.
//   sku: el producto a editar (null = cerrada)
//   onCerrar(guardado): guardado = true si se guardaron cambios
export default function EditarProductoRapido({ sku, user, sucursal, addToast, onCerrar }) {
  if (!sku) return null
  return createPortal(
    <div className="editor-rapido">
      <ProductosPage key={sku} editarSku={sku} onCerrarEditor={onCerrar}
        addToast={addToast} user={user} sucursalActiva={sucursal} />
    </div>,
    document.body,
  )
}
