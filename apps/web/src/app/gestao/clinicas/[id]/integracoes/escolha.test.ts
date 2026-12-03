import type {
  AlertaDoMedx,
  CatalogoDoMedxNoPainel,
  EscolhaAnteriorDoMedx,
  EscolhaDoMedxNoPainel,
  IntegracaoNoPainel,
} from '@fir/contracts'
import { describe, expect, it } from 'vitest'
import {
  avisoDeRevogacao,
  corpoDaEscolha,
  ehTroca,
  oQueFaltaParaLigar,
  opcaoDaUnidade,
  alertasAbertos,
  podeTrocarChaveDaConta,
  repeticoesDoAlerta,
  rotuloDaEscolhaAnterior,
  setorSugerido,
  estadoDaIntegracao,
  setorSemConsultas,
  setorNoLugarDoVazio,
  rotuloDoSetor,
  avisoDoSetorDaConta,
} from './escolha'

const unidade = (o: Partial<CatalogoDoMedxNoPainel['unidades'][number]> & { id: string; nome: string }) => ({
  cidade: null,
  razaoSocial: null,
  tomadaPor: null,
  indisponivel: false,
  ...o,
})

const catalogo: CatalogoDoMedxNoPainel = {
  testadoEm: '2026-11-25T12:00:00.000Z',
  unidades: [
    unidade({ id: '1', nome: 'Centro', cidade: 'Salvador - BA' }),
    unidade({ id: '2', nome: 'Norte', cidade: 'Feira de Santana - BA', tomadaPor: 'Clínica Exemplo Norte', indisponivel: true }),
    unidade({ id: '3', nome: 'Praia', indisponivel: true }),
    unidade({ id: '4', nome: 'Geral', cidade: 'Salvador - BA', razaoSocial: 'Exemplo Saúde Ltda.' }),
    unidade({ id: '-5', nome: 'Litoral' }),
  ],
  setores: [
    { id: '10', nome: 'Agenda Centro', consultasProximas: null },
    { id: '11', nome: 'Recepção Litoral manhã', consultasProximas: null },
    { id: '12', nome: 'Recepção Litoral tarde', consultasProximas: null },
    { id: '13', nome: 'Telemedicina', consultasProximas: null },
  ],
}

const escolha = (unidadeId: string | null, setorId: string | null): EscolhaDoMedxNoPainel => ({
  escolhaId: 'e1',
  escolhidaEm: '2026-11-20T12:00:00.000Z',
  unidade: unidadeId === null ? null : { id: unidadeId, nome: 'Centro', cidade: null },
  setor: setorId === null ? null : { id: setorId, nome: 'Agenda Centro' },
})

describe('a lista "Qual clínica do MedX é esta?"', () => {
  it('a tomada por outra clínica do grupo fica bloqueada, com o nome dela', () => {
    expect(opcaoDaUnidade(catalogo.unidades[1]!)).toEqual({ bloqueada: true, detalhe: 'Já é da Clínica Exemplo Norte' })
  })

  it('a tomada fora do grupo fica bloqueada SEM nome: só "indisponível" (SG-4)', () => {
    const o = opcaoDaUnidade(catalogo.unidades[2]!)
    expect(o).toEqual({ bloqueada: true, detalhe: 'indisponível' })
  })

  it('a livre mostra a cidade, e a razão social só quando o servidor a manda', () => {
    expect(opcaoDaUnidade(catalogo.unidades[0]!)).toEqual({ bloqueada: false, detalhe: 'Salvador - BA' })
    expect(opcaoDaUnidade(catalogo.unidades[3]!)).toEqual({
      bloqueada: false,
      detalhe: 'Salvador - BA · Exemplo Saúde Ltda.',
    })
    expect(opcaoDaUnidade(catalogo.unidades[4]!)).toEqual({ bloqueada: false, detalhe: '' })
  })
})

describe('a sugestão do setor', () => {
  it('um setor com o nome da unidade: sugerido', () => {
    expect(setorSugerido(catalogo, '1')?.id).toBe('10')
  })

  it('dois setores com o nome: sem sugestão', () => {
    expect(setorSugerido(catalogo, '-5')).toBeNull()
  })

  it('nenhum setor com o nome, ou nenhuma unidade marcada: sem sugestão', () => {
    expect(setorSugerido(catalogo, '4')).toBeNull()
    expect(setorSugerido(catalogo, null)).toBeNull()
  })
})

describe('a troca exige a confirmação do titular; a primeira escolha não', () => {
  const confirmacao = { confirmadaPor: '  Rafael  ', confirmadaEm: '2026-11-25' }

  it('primeira escolha: sem confirmação no corpo', () => {
    expect(ehTroca(null, '1', '10')).toBe(false)
    expect(corpoDaEscolha(null, '1', '10', confirmacao)).toEqual({ unidadeId: '1', setorId: '10' })
  })

  it('mesma escolha de novo: não é troca', () => {
    expect(ehTroca(escolha('1', '10'), '1', '10')).toBe(false)
  })

  it('trocar a unidade, trocar o setor ou tirar um deles: é troca, e a confirmação vai', () => {
    for (const [u, s] of [
      ['4', '10'],
      ['1', '13'],
      ['1', null],
      [null, '10'],
    ] as const) {
      expect(ehTroca(escolha('1', '10'), u, s)).toBe(true)
      expect(corpoDaEscolha(escolha('1', '10'), u, s, confirmacao)).toEqual({
        unidadeId: u,
        setorId: s,
        confirmacaoDoTitular: { confirmadaPor: 'Rafael', confirmadaEm: '2026-11-25' },
      })
    }
  })

  it('escolha sem unidade nem setor gravados conta como primeira', () => {
    expect(ehTroca(escolha(null, null), '1', '10')).toBe(false)
  })
})

const integracao = (o: Partial<IntegracaoNoPainel>): IntegracaoNoPainel => ({
  provedor: 'medx',
  estado: 'ok',
  finalDaChave: '7Qe2',
  verificadaEm: '2026-11-25T12:00:00.000Z',
  usuarioExterno: 'Usuário',
  contaExterna: null,
  escopos: [],
  unidades: 2,
  ligadoAgenda: false,
  ligadoFaturamento: false,
  metaMedidaPor: 'fir',
  statusDeCancelado: [],
  catalogoDeStatus: [],
  agenda: null,
  termo: { assinadoEm: '2026-11-01', assinadoPor: 'Ana', versao: 'v2' },
  ultimoErro: '',
  escolha: escolha('1', '10'),
  autorizacaoDoTitular: { titularNome: 'T', assinadaPor: 'T', assinadaEm: '2026-11-02', versao: 'v2', daContaAtual: true },
  contaNoGrupo: null,
  temConta: true,
  clinicasDaConta: [],
  ...o,
})

describe('o que falta para ligar', () => {
  it('tudo certo: nada falta', () => {
    expect(oQueFaltaParaLigar(integracao({}), 'agenda')).toBeNull()
    expect(oQueFaltaParaLigar(integracao({}), 'faturamento')).toBeNull()
  })

  it('agenda exige o setor; faturamento exige a unidade', () => {
    expect(oQueFaltaParaLigar(integracao({ escolha: escolha('1', null) }), 'agenda')).toMatch(/setor/)
    expect(oQueFaltaParaLigar(integracao({ escolha: escolha('1', null) }), 'faturamento')).toBeNull()
    expect(oQueFaltaParaLigar(integracao({ escolha: escolha(null, '10') }), 'faturamento')).toMatch(/clínica do MedX/)
    expect(oQueFaltaParaLigar(integracao({ escolha: escolha(null, '10') }), 'agenda')).toBeNull()
  })

  it('a autorização de outra conta não vale', () => {
    const d = integracao({
      autorizacaoDoTitular: { titularNome: 'T', assinadaPor: 'T', assinadaEm: '2026-11-02', versao: 'v2', daContaAtual: false },
    })
    expect(oQueFaltaParaLigar(d, 'agenda')).toMatch(/autorização do titular/)
    expect(oQueFaltaParaLigar(integracao({ autorizacaoDoTitular: null }), 'faturamento')).toMatch(/autorização do titular/)
  })

  it('termo e teste vêm antes de tudo', () => {
    expect(oQueFaltaParaLigar(integracao({ termo: null }), 'agenda')).toMatch(/termo/)
    expect(oQueFaltaParaLigar(integracao({ estado: 'nao_verificada' }), 'agenda')).toMatch(/Testar conexão/)
  })
})

describe('o aviso de revogação (R7), com os nomes do servidor', () => {
  it('duas outras clínicas: a frase exata da R7, "desliga as três"', () => {
    expect(avisoDeRevogacao(['Clínica X', 'Clínica Y'])).toBe(
      'Esta chave também é usada em Clínica X e Clínica Y. Revogar no MedX desliga as três. Remover aqui desliga só esta.',
    )
  })

  it('uma outra clínica: "as duas"; três: vírgula e "e", "as quatro"', () => {
    expect(avisoDeRevogacao(['Clínica X'])).toBe(
      'Esta chave também é usada em Clínica X. Revogar no MedX desliga as duas. Remover aqui desliga só esta.',
    )
    expect(avisoDeRevogacao(['A', 'B', 'C'])).toBe(
      'Esta chave também é usada em A, B e C. Revogar no MedX desliga as quatro. Remover aqui desliga só esta.',
    )
  })

  it('a contagem é a lista mais esta, também acima de dez (algarismos)', () => {
    const doze = Array.from({ length: 11 }, (_, i) => `C${i + 1}`)
    expect(avisoDeRevogacao(doze)).toContain('desliga as 12.')
  })

  it('sem outras clínicas: o aviso simples', () => {
    expect(avisoDeRevogacao([])).toBe('Revogue também o token no MedX: remover aqui não revoga lá.')
  })
})

describe('"Trocar a chave da conta" só existe com conta (temConta do servidor)', () => {
  it('segue temConta, e não um palpite pela escolha ou pela autorização', () => {
    expect(podeTrocarChaveDaConta(integracao({ temConta: true, escolha: null, autorizacaoDoTitular: null }))).toBe(true)
    expect(podeTrocarChaveDaConta(integracao({ temConta: false }))).toBe(false)
  })

  it('sem chave guardada, não há o que trocar', () => {
    expect(podeTrocarChaveDaConta(integracao({ temConta: true, finalDaChave: null }))).toBe(false)
  })
})

describe('as escolhas anteriores (LG-7)', () => {
  const anterior = (o: Partial<EscolhaAnteriorDoMedx>): EscolhaAnteriorDoMedx => ({
    escolhaId: 'e0',
    unidadeNome: 'Centro',
    setorNome: 'Agenda Centro',
    ativaDe: '2026-10-01T12:00:00.000Z',
    ativaAte: '2026-11-20T12:00:00.000Z',
    cartoesAbertos: 3,
    marcadaErradaEm: null,
    ...o,
  })

  it('a clínica do MedX e o setor; o lado que faltava, por extenso', () => {
    expect(rotuloDaEscolhaAnterior(anterior({}))).toBe('Centro · Agenda Centro')
    expect(rotuloDaEscolhaAnterior(anterior({ unidadeNome: null }))).toBe('sem clínica do MedX · Agenda Centro')
    expect(rotuloDaEscolhaAnterior(anterior({ setorNome: null }))).toBe('Centro · sem setor')
  })
})

describe('os alertas ao Operador (R10.1)', () => {
  const alerta = (o: Partial<AlertaDoMedx>): AlertaDoMedx => ({
    id: 'a1',
    tipo: 'troca_de_escolha',
    mensagem: 'A clínica do MedX ou o setor da agenda desta clínica foi trocado.',
    em: '2026-11-25T12:00:00.000Z',
    ultimaEm: '2026-11-25T12:00:00.000Z',
    ocorrencias: 1,
    vistoEm: null,
    ...o,
  })

  it('no topo, só os não vistos, na ordem do servidor', () => {
    const lista = [alerta({ id: 'a' }), alerta({ id: 'b', vistoEm: '2026-11-25T13:00:00.000Z' }), alerta({ id: 'c' })]
    expect(alertasAbertos(lista).map((a) => a.id)).toEqual(['a', 'c'])
  })

  it('a repetição aparece só quando repetiu', () => {
    expect(repeticoesDoAlerta(alerta({}))).toBeNull()
    expect(repeticoesDoAlerta(alerta({ ocorrencias: 7 }))).toBe('aconteceu 7 vezes')
  })
})

describe('a linha de estado e o setor sem consultas (02/12/2026)', () => {
  const ciclo = (lidos: number, resultado: 'ok' | 'falhou' = 'ok', n = 0) => ({
    em: `2026-12-02T1${n}:00:00.000Z`,
    janelaDe: '2026-12-02T03:00:00.000Z',
    janelaAte: '2026-01-31T03:00:00.000Z',
    agendamentosLidos: lidos,
    paginas: 2,
    chamadasDeContato: 0,
    confirmacoesPorId: 0,
    resultado,
  })
  const agenda = (ciclos: ReturnType<typeof ciclo>[], ultimoErro = '') => ({
    ativa: true,
    ultimaLeituraEm: null,
    ultimoSucessoEm: null,
    ultimoErro,
    ultimoResumo: null,
    ciclos,
  })
  const ligada = (o: Partial<IntegracaoNoPainel>) =>
    integracao({ ligadoAgenda: true, ligadoFaturamento: true, statusDeCancelado: [0], ...o })

  it('quatro leituras certas com zero: o setor está vazio; uma com consultas, ou uma falha no meio, não', () => {
    expect(setorSemConsultas(agenda([ciclo(0), ciclo(0), ciclo(0), ciclo(0)]))).toBe(true)
    expect(setorSemConsultas(agenda([ciclo(0), ciclo(0), ciclo(0)]))).toBe(false)
    expect(setorSemConsultas(agenda([ciclo(0), ciclo(0), ciclo(0), ciclo(3)]))).toBe(false)
    expect(setorSemConsultas(agenda([ciclo(0), ciclo(0, 'falhou'), ciclo(0), ciclo(0)]))).toBe(false)
    expect(setorSemConsultas(null)).toBe(false)
  })

  it('o caso do Dr. Alyson: ligada, lendo zero, aparece o aviso para conferir o setor no passo 5', () => {
    const linhas = estadoDaIntegracao(ligada({ agenda: agenda([ciclo(0), ciclo(0), ciclo(0), ciclo(0)]) }))
    // O botão pede o teste (a lista dos setores vem dele) e leva à escolha.
    expect(linhas[0]).toMatchObject({ tom: 'alerta', acao: { rotulo: 'Trocar o setor', passo: 4, testar: true } })
    expect(linhas[0]!.texto).toMatch(/Agenda Centro não trouxe nenhuma consulta.*passo 5/)
  })

  it('o caso do Núcleo: sem autorização, diz que a agenda e o faturamento esperam o passo 6', () => {
    const linhas = estadoDaIntegracao(integracao({ ligadoAgenda: false, ligadoFaturamento: false, autorizacaoDoTitular: null, statusDeCancelado: [] }))
    expect(linhas.map((l) => l.texto)).toEqual([
      expect.stringMatching(/^Agenda desligada\. .*passo 6/),
      expect.stringMatching(/^Faturamento desligado\. .*passo 6/),
      expect.stringMatching(/passo 8/),
    ])
    expect(linhas.map((l) => l.acao?.passo)).toEqual([6, 6, 8])
  })

  it('lendo: diz quantas consultas vieram; leitura com erro mostra o erro', () => {
    expect(estadoDaIntegracao(ligada({ agenda: agenda([ciclo(14)]) }))[0]).toEqual({
      tom: 'bom',
      texto: 'Agenda lendo o setor Agenda Centro: 14 consultas na última leitura.',
    })
    expect(estadoDaIntegracao(ligada({ agenda: agenda([ciclo(1)], 'O MedX está fora do ar.') }))[0]).toMatchObject({ tom: 'mau' })
  })

  it('teste recusado vem antes de tudo; só FIR não tem linha', () => {
    expect(estadoDaIntegracao(integracao({ estado: 'recusada', ultimoErro: 'O MedX recusou a chave.' }))).toEqual([
      {
        tom: 'mau',
        texto: 'O último teste de conexão falhou: O MedX recusou a chave. Use Testar conexão de novo.',
        acao: { rotulo: 'Testar a conexão', passo: 3, testar: true },
      },
    ])
    expect(estadoDaIntegracao(integracao({ provedor: 'so_fir' }))).toEqual([])
  })
})

describe('o setor no lugar do vazio', () => {
  const dois = { ...catalogo, setores: [{ id: '-501', nome: 'FILIAL - SCC', consultasProximas: null }, { id: '1', nome: 'Clínica', consultasProximas: null }] }
  it('a conta tem só um outro setor: ele é a sugestão', () => {
    expect(setorNoLugarDoVazio(dois, '-501')).toEqual({ id: '1', nome: 'Clínica', consultasProximas: null })
  })
  it('mais de um outro, ou setor nenhum vazio: a FIR não adivinha', () => {
    expect(setorNoLugarDoVazio(catalogo, '10')).toBeNull()
    expect(setorNoLugarDoVazio(dois, null)).toBeNull()
  })
})

describe('a contagem de consultas por setor (03/12/2026)', () => {
  const contado = (id: string, nome: string, consultasProximas: number | null) => ({ id, nome, consultasProximas })
  it('com mais de um outro setor, sugere o único que tem consultas', () => {
    const c = { ...catalogo, setores: [contado('-501', 'FILIAL - SCC', 0), contado('1', 'Clínica', 200), contado('2', 'Telemedicina', 0)] }
    expect(setorNoLugarDoVazio(c, '-501')?.nome).toBe('Clínica')
    const dois = { ...c, setores: [...c.setores, contado('3', 'Estética', 12)] }
    expect(setorNoLugarDoVazio(dois, '-501')).toBeNull()
  })
  it('a opção do setor diz quantas consultas ele tem e se está vazio', () => {
    expect(rotuloDoSetor(contado('1', 'Clínica', 200), null)).toBe('Clínica (200 ou mais consultas nos próximos 14 dias)')
    expect(rotuloDoSetor(contado('-501', 'FILIAL - SCC', 0), '-501')).toBe(
      'FILIAL - SCC (nenhuma consulta nos próximos 14 dias; vazio nas últimas leituras)',
    )
    expect(rotuloDoSetor(contado('2', 'Telemedicina', 1), null)).toBe('Telemedicina (1 consulta nos próximos 14 dias)')
    expect(rotuloDoSetor(contado('3', 'Estética', null), null)).toBe('Estética')
  })
})

describe('o aviso do setor que pode trazer a agenda de outra clínica da conta', () => {
  const conta = (unidades: { id: string; nome: string }[], setores: { id: string; nome: string; consultasProximas: number | null }[]): CatalogoDoMedxNoPainel => ({
    testadoEm: '2026-12-03T12:00:00.000Z',
    unidades: unidades.map((u) => unidade(u)),
    setores,
  })
  const duasClinicas = conta(
    [{ id: '1', nome: 'SEDE (Matriz) - Recife' }, { id: '-7', nome: 'FILIAL - Olinda' }],
    [{ id: '1', nome: 'Clínica', consultasProximas: 150 }, { id: '-9', nome: 'FILIAL - Olinda', consultasProximas: 0 }],
  )

  it('conta com duas clínicas e um setor sem o nome desta: avisa, com as clínicas e a contagem', () => {
    expect(avisoDoSetorDaConta(duasClinicas, '-7', '1')).toBe(
      'Esta conta do MedX tem 2 clínicas: SEDE (Matriz) - Recife e FILIAL - Olinda. ' +
        'O setor Clínica (150 consultas nos próximos 14 dias) não tem o nome desta clínica e pode guardar as consultas das outras. ' +
        'Se escolher este setor, todas as consultas marcadas nele aparecem aqui. ' +
        'Para trazer só as desta clínica, a recepção dela marca as consultas num setor só dela no MedX.',
    )
  })

  it('o setor com o nome desta clínica não avisa', () => {
    expect(avisoDoSetorDaConta(duasClinicas, '-7', '-9')).toBeNull()
  })

  it('conta com uma clínica só, ou sem setor escolhido, não avisa', () => {
    const uma = conta([{ id: '4', nome: 'Geral' }], [{ id: '1', nome: 'Clínica', consultasProximas: 12 }])
    expect(avisoDoSetorDaConta(uma, '4', '1')).toBeNull()
    expect(avisoDoSetorDaConta(duasClinicas, '-7', null)).toBeNull()
  })

  it('sem contagem, avisa sem número; com mais de cinco clínicas, só a quantidade', () => {
    const muitas = conta(
      ['A', 'B', 'C', 'D', 'E', 'F'].map((n, i) => ({ id: String(i), nome: `Unidade ${n}` })),
      [{ id: '1', nome: 'Geral', consultasProximas: null }],
    )
    expect(avisoDoSetorDaConta(muitas, '0', '1')).toBe(
      'Esta conta do MedX tem 6 clínicas. O setor Geral não tem o nome desta clínica e pode guardar as consultas das outras. ' +
        'Se escolher este setor, todas as consultas marcadas nele aparecem aqui. ' +
        'Para trazer só as desta clínica, a recepção dela marca as consultas num setor só dela no MedX.',
    )
  })
})
