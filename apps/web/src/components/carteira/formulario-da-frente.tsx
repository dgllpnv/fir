'use client'

import type { FormularioDaFrente } from '@fir/contracts'
import { diaMes } from './rotina-pecas'

/**
 * **O FORMULÁRIO DE CADA FRENTE NA TAREFA** (W3; ADR
 * 2026-12-07-formularios-dos-parceiros-na-tarefa).
 *
 * Embaixo da caixa da frente: se o parceiro já respondeu na semana (da
 * planilha do cliente, lida pelo servidor) e o botão de WhatsApp para enviar
 * o formulário ou cobrar. Nada aqui decide semana nem situação — vem pronto;
 * a tela só escolhe as palavras.
 */

type Instante = NonNullable<FormularioDaFrente['respondidoEm']>

export const emTexto = (i: Instante): string => `${diaMes(i.dia)} às ${i.hora}`

/** A linha de situação, em palavras de quem usa. */
export function situacaoEmTexto(f: FormularioDaFrente): string {
  if (f.situacao === 'respondido') return f.respondidoEm === null ? 'Respondeu nesta semana' : `Respondeu em ${emTexto(f.respondidoEm)}`
  if (f.situacao === 'sem_planilha') return 'Sem planilha cadastrada: não dá para saber se respondeu'
  if (f.situacao === 'sem_aba') return 'A planilha não tem a aba desta frente: não dá para saber se respondeu'
  if (f.situacao === 'sem_parceiro') return 'Sem parceiro com formulário cadastrado: não se aplica'
  return 'Ainda não respondeu nesta semana'
}

export type AcaoDoFormulario =
  | { readonly tipo: 'enviar'; readonly chave: 'formulario' | 'cobranca'; readonly rotulo: string }
  | { readonly tipo: 'aviso'; readonly texto: string }
  | { readonly tipo: 'nada' }

/**
 * O que oferecer ao lado da frente. Primeiro envio da tarefa: o formulário;
 * depois de uma mensagem confirmada, a cobrança (o texto dela já leva o link).
 * Respondido ou marcado à mão: nada a fazer.
 */
export function acaoDoFormulario(f: FormularioDaFrente, feito: boolean, enviadoNoDia: string | null): AcaoDoFormulario {
  if (f.situacao === 'respondido' || f.situacao === 'sem_parceiro' || feito) return { tipo: 'nada' }
  if (f.naoContatar) return { tipo: 'aviso', texto: 'Parceiro pediu para não receber mensagens' }
  if (!f.temWhatsapp) return { tipo: 'aviso', texto: 'Sem WhatsApp do parceiro no cadastro' }
  const jaEnviou = enviadoNoDia !== null || f.ultimoEnvioEm !== null
  return jaEnviou
    ? { tipo: 'enviar', chave: 'cobranca', rotulo: 'Cobrar pelo WhatsApp' }
    : { tipo: 'enviar', chave: 'formulario', rotulo: 'Enviar formulário' }
}

export function FormularioDaFrenteNaTarefa({
  formulario,
  feito,
  enviadoNoDia,
  aoEnviar,
}: {
  formulario: FormularioDaFrente
  feito: boolean
  /** O dia de uma mensagem confirmada agora, antes de a lista recarregar. */
  enviadoNoDia: string | null
  aoEnviar: (chave: 'formulario' | 'cobranca') => void
}) {
  const acao = acaoDoFormulario(formulario, feito, enviadoNoDia)
  const enviado = enviadoNoDia ?? formulario.ultimoEnvioEm?.dia ?? null
  return (
    <div className="rot-int-form">
      <span className={formulario.situacao === 'respondido' ? 'rot-int-ok' : 'rot-int-form-mudo'}>
        {situacaoEmTexto(formulario)}
      </span>
      {enviado !== null && formulario.situacao !== 'respondido' ? (
        <span className="rot-int-form-mudo"> · mensagem enviada em {diaMes(enviado)}</span>
      ) : null}
      {acao.tipo === 'enviar' ? (
        <button type="button" className="link rot-int-mini" onClick={() => aoEnviar(acao.chave)}>
          {acao.rotulo}
        </button>
      ) : acao.tipo === 'aviso' ? (
        <span className="rot-int-form-mudo"> · {acao.texto}</span>
      ) : null}
    </div>
  )
}
