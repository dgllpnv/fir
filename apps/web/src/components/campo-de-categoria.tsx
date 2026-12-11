'use client'

import {
  type CategoriaDeDespesaNaLista,
  LIMITES_DE_CATEGORIA_DE_DESPESA,
  type ListaDeCategoriasDeDespesa,
} from '@fir/contracts'
import { categoriasEmOrdem } from '@fir/domain'
import { useState } from 'react'
import { chamar, ErroDaApi } from '@/lib/api'
import { useDados } from '@/lib/dados'

/**
 * **O campo Categoria da conta a pagar**, com "+ Incluir categoria" (pedido da
 * diretoria, 11/12/2026; ADR 2026-12-11).
 *
 * As dez fixas continuam as mesmas; a clínica inclui outras, cada uma fixa ou
 * variável. Este campo só aparece no formulário de conta, que só abre para
 * quem tem `contas.gerir` — a mesma chave que a rota cobra para incluir.
 *
 * Enquanto a lista não chega, as dez da tabela: o formulário nunca abre com o
 * campo vazio. A desativada só aparece quando é a categoria que a conta JÁ
 * tem — a conta antiga continua editável sem trocar de categoria.
 */
const PADRAO: CategoriaDeDespesaNaLista[] = categoriasEmOrdem([]).map((c) => ({
  ...c,
  id: null,
  ativa: true,
}))

export function CampoDeCategoria({
  valor,
  original,
  aoTrocar,
}: {
  valor: string
  /** A categoria gravada na conta (edição), ou `null` numa conta nova. */
  original: string | null
  aoTrocar: (nome: string) => void
}) {
  const lista = useDados<ListaDeCategoriasDeDespesa>('v1/categorias-de-despesa')
  const todas = lista.dados?.itens ?? PADRAO
  const oferecidas = todas.filter((c) => c.ativa || c.nome === original)
  const daClinica = todas.filter((c) => c.daClinica)
  const atual = todas.find((c) => c.nome === valor)

  const [incluindo, setIncluindo] = useState(false)
  const [nome, setNome] = useState('')
  const [tipo, setTipo] = useState<'fixa' | 'variavel' | ''>('')
  const [erro, setErro] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)

  async function incluir(): Promise<void> {
    setErro(null)
    const limpo = nome.trim()
    if (limpo.length < LIMITES_DE_CATEGORIA_DE_DESPESA.min) {
      return setErro('O nome precisa de ao menos 2 caracteres.')
    }
    if (tipo === '') return setErro('Diga se a despesa é fixa ou variável.')
    setOcupado(true)
    try {
      const nova = await chamar<CategoriaDeDespesaNaLista>('v1/categorias-de-despesa', {
        method: 'POST',
        body: JSON.stringify({ nome: limpo, tipo }),
      })
      lista.trocar((l) => ({ itens: categoriasEmOrdemDaLista([...l.itens, nova]) }))
      aoTrocar(nova.nome)
      setNome('')
      setTipo('')
      setIncluindo(false)
    } catch (e) {
      setErro(e instanceof ErroDaApi ? e.message : 'Não consegui falar com o servidor.')
    } finally {
      setOcupado(false)
    }
  }

  async function mudarEstado(c: CategoriaDeDespesaNaLista): Promise<void> {
    if (c.id === null) return
    setErro(null)
    setOcupado(true)
    try {
      const nova = await chamar<CategoriaDeDespesaNaLista>(`v1/categorias-de-despesa/${c.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ ativa: !c.ativa }),
      })
      lista.trocar((l) => ({ itens: l.itens.map((x) => (x.id === nova.id ? nova : x)) }))
    } catch (e) {
      setErro(e instanceof ErroDaApi ? e.message : 'Não consegui falar com o servidor.')
    } finally {
      setOcupado(false)
    }
  }

  return (
    <div style={{ display: 'grid', alignContent: 'start' }}>
      <label className="campo">
        Categoria
        <select value={valor} onChange={(e) => aoTrocar(e.target.value)}>
          <optgroup label="Despesas fixas">
            {oferecidas
              .filter((c) => c.tipo === 'fixa')
              .map((c) => (
                <option key={c.nome}>{c.nome}</option>
              ))}
          </optgroup>
          <optgroup label="Despesas variáveis">
            {oferecidas
              .filter((c) => c.tipo === 'variavel')
              .map((c) => (
                <option key={c.nome}>{c.nome}</option>
              ))}
          </optgroup>
        </select>
        <small>
          {atual === undefined
            ? ''
            : atual.daClinica
              ? `Incluída pela clínica · despesa ${atual.tipo === 'fixa' ? 'fixa' : 'variável'}${atual.ativa ? '' : ' · desativada'}`
              : atual.desc}
        </small>
      </label>

      {incluindo ? (
        <div className="cartao" style={{ display: 'grid', gap: 10, marginTop: 8 }}>
          <label className="campo">
            Nome da nova categoria
            <input
              maxLength={LIMITES_DE_CATEGORIA_DE_DESPESA.max}
              value={nome}
              placeholder="Ex.: Arrendamento de equipamento"
              onChange={(e) => setNome(e.target.value)}
            />
          </label>
          <label className="campo">
            Tipo de despesa
            <select value={tipo} onChange={(e) => setTipo(e.target.value as 'fixa' | 'variavel' | '')}>
              <option value="">Escolha</option>
              <option value="fixa">Fixa (repete todo mês)</option>
              <option value="variavel">Variável</option>
            </select>
            <small>Define em que grupo ela entra na Visão do mês. Não muda depois.</small>
          </label>
          {daClinica.length === 0 ? null : (
            <div>
              <p className="nota" style={{ margin: '0 0 6px' }}>
                Categorias já incluídas pela clínica
              </p>
              {daClinica.map((c) => (
                <div
                  key={c.nome}
                  style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}
                >
                  <span>
                    {c.nome}
                    {c.ativa ? '' : ' (desativada)'}
                  </span>
                  <button
                    type="button"
                    className="link"
                    disabled={ocupado}
                    onClick={() => void mudarEstado(c)}
                  >
                    {c.ativa ? 'Desativar' : 'Reativar'}
                  </button>
                </div>
              ))}
            </div>
          )}
          {erro === null ? null : (
            <p className="erro" role="alert" style={{ margin: 0 }}>
              {erro}
            </p>
          )}
          <span className="botoes">
            <button type="button" className="btn" disabled={ocupado} onClick={() => void incluir()}>
              Incluir
            </button>
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                setIncluindo(false)
                setErro(null)
              }}
            >
              Cancelar
            </button>
          </span>
        </div>
      ) : (
        <button
          type="button"
          className="link"
          style={{ justifySelf: 'start', marginTop: 4 }}
          onClick={() => setIncluindo(true)}
        >
          + Incluir categoria
        </button>
      )}
    </div>
  )
}

/** A lista depois de incluir, na mesma ordem que o servidor devolveria. */
function categoriasEmOrdemDaLista(itens: readonly CategoriaDeDespesaNaLista[]): CategoriaDeDespesaNaLista[] {
  const porNome = new Map(itens.map((c) => [c.nome, c]))
  return categoriasEmOrdem(itens.filter((c) => c.daClinica)).map((c) => porNome.get(c.nome)!)
}
