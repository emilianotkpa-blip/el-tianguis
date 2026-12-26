import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import '@fontsource-variable/plus-jakarta-sans'
import './styles.css'
import { instalarTeclasFormulario } from "./teclasFormulario"

// ↓ ↑ entre campos y Enter para guardar en todas las ventanas
instalarTeclasFormulario()

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
