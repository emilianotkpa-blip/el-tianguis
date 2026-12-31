// Glosario de teclas de todo el sistema. Es lo que muestra la ventana de
// atajos (F1). Si se agrega un atajo en una pantalla, se anota aquí también.

export const ATAJOS = [
  {
    titulo: "En cualquier pantalla",
    teclas: [
      [["F1"], "Abrir este glosario de teclas (también Ctrl + /)"],
      [["Ctrl", "K"], "Ir a otra pantalla: escribe su nombre, ↑ ↓ para elegir y Enter"],
      [["Ctrl", "M"], "Ir al menú de la izquierda: ↑ ↓ para moverte, Enter abre, Esc regresa"],
      [["N"], "Nuevo (cliente, producto, proveedor, cotización…) en la pantalla abierta"],
      [["Tab"], "Pasar al siguiente botón o campo (Shift + Tab: al anterior)"],
      [["Esc"], "Cerrar la ventana abierta o regresar"],
    ],
  },
  {
    titulo: "Ventanas y formularios",
    teclas: [
      [["↓"], "Siguiente campo"],
      [["↑"], "Campo anterior"],
      [["Enter"], "Guardar (en un texto largo: Ctrl + Enter)"],
      [["←", "→"], "En un desplegable cerrado: cambiar la opción"],
      [["Espacio"], "Marcar o desmarcar una casilla"],
    ],
  },
  {
    titulo: "Venta rápida",
    teclas: [
      [["F2"], "Buscar productos (escanear o escribir)"],
      [["F3"], "Elegir cliente: escribe su nombre, ↑ ↓ y Enter"],
      [["F4"], "Ir a la nota para cambiar cantidades"],
      [["F10"], "Avanzar: de los productos al cobro y, en el cobro, cobrar"],
      [["F6"], "Se lo lleva · paga después"],
      [["Alt", "V"], "Cambiar entre vista Normal y Tablero (F7 también, si el navegador lo deja)"],
      [["F8"], "Poner la nota en espera y atender al siguiente"],
      [["F9"], "Agregar un producto sin código"],
      [["Esc"], "Regresar al buscador (sin nada en la nota: cerrar)"],
    ],
  },
  {
    titulo: "Venta rápida · productos y tablero",
    teclas: [
      [["↓"], "Del buscador a los productos (o al tablero)"],
      [["←", "→", "↑", "↓"], "Moverse entre productos o renglones del tablero"],
      [["Enter"], "Agregar el producto / abrir el renglón"],
      [["B"], "En presentaciones: pesar en la báscula"],
      [["E"], "En presentaciones: editar el producto"],
      [["*"], "Sobre un producto: ponerlo o quitarlo de favoritos (tablero)"],
      [["Supr"], "Sobre un favorito: quitarlo"],
      [["G", "$"], "En la báscula: por peso o por precio"],
    ],
  },
  {
    titulo: "Venta rápida · la nota",
    teclas: [
      [["↑", "↓"], "Moverse entre renglones"],
      [["+", "−"], "Una pieza más o una menos"],
      [["0–9"], "Escribir la cantidad (Enter para confirmar)"],
      [["Supr"], "Quitar el renglón"],
      [["E"], "Editar el producto (la nota no se pierde)"],
      [["Esc"], "Regresar al buscador"],
    ],
  },
  {
    titulo: "Venta rápida · cobro",
    teclas: [
      [["←", "→"], "Cambiar forma de pago"],
      [["E"], "Efectivo"],
      [["T"], "Tarjeta"],
      [["R"], "Transferencia"],
      [["V"], "Vale"],
      [["0–9"], "Cuánto da el cliente con esa forma de pago"],
      [["+"], "Repartir el pago en otra forma (ej. parte efectivo, parte tarjeta)"],
      [["↑", "↓"], "Cambiar de renglón de pago / folio de la terminal / cliente"],
      [["Enter", "F10"], "Cobrar"],
      [["Enter"], "Ya cobrada: empezar otra venta"],
    ],
  },
  {
    titulo: "Ventas (nota en tres pasos)",
    teclas: [
      [["↓", "←", "→", "↑"], "Del buscador a los productos y entre ellos"],
      [["Enter"], "Agregar producto / pasar a verificar / enviar a Caja"],
      [["←", "→"], "En verificar: Cliente, Editar carrito, Enviar a Caja"],
      [["F8"], "Poner la nota en espera"],
    ],
  },
  {
    titulo: "Caja",
    teclas: [
      [["F2"], "Abrir Venta rápida"],
      [["0–9"], "Escribir o escanear el folio de la nota para cobrarla"],
      [["Enter"], "Sí, cobrar esta nota / continuar"],
      [["←", "→"], "Forma de pago"],
      [["↑", "↓"], "Renglón de pago"],
      [["+"], "Agregar otra forma de pago"],
      [["Esc"], "Cancelar o regresar"],
    ],
  },
]
