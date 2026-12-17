'use client'

import { useEffect, useState } from 'react'
import { EVENTO_USO_AUTOMATIZADO } from '@/lib/api'

/**
 * O aviso do detector de automação, fixo no topo de QUALQUER tela.
 *
 * Montado uma vez, no layout raiz: a frase vem do servidor (`chamar` a
 * repassa por evento), então a tela escrita amanhã mostra o aviso sem saber
 * que ele existe — o mesmo raciocínio do desvio da senha provisória.
 */
export function AvisoDeAutomacao() {
  const [aviso, setAviso] = useState<string | null>(null)

  useEffect(() => {
    const ouvir = (e: Event) => {
      if (e instanceof CustomEvent && typeof e.detail === 'string') setAviso(e.detail)
    }
    window.addEventListener(EVENTO_USO_AUTOMATIZADO, ouvir)
    return () => window.removeEventListener(EVENTO_USO_AUTOMATIZADO, ouvir)
  }, [])

  if (aviso === null) return null
  return (
    <div className="aviso-de-automacao" role="alert">
      <p>{aviso}</p>
      <button type="button" onClick={() => setAviso(null)}>
        Entendi
      </button>
    </div>
  )
}
