import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import { randomBytes, randomUUID } from 'node:crypto'
import pg from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AppModule } from '../app.module'
import { LimitePorOrigem } from '../autenticacao/limite-por-origem'
import { hashDeSenha } from '../autenticacao/senha'
import { BancoService } from '../banco/banco.service'
import { clinicaIdDeFonteConfiavel } from '../banco/clinica-id'
import { apagarClinicaDeTeste, apagarOperadorDeTeste, declararAtorSistema } from '../banco/limpeza-de-teste'
import { registrarCookie } from '../main'
import { AberturaDeIntegracoes, ImpressoesDeIntegracoes, SeloDeIntegracoes } from './cofre-de-integracoes'
import { PEDIDO_DE_TESTE_DE_INTEGRACAO } from './integracoes-no-painel.service'
import { ErroDoMedx } from './medx/erros'
import { LeitorDoMedx } from './medx/leitor-do-medx'
import type { Transporte } from './medx/transporte'
import { TesteDeConexao } from './teste-de-conexao'

/**
 * O PAINEL DO MEDX POR GRUPO (spec `medx-o-que-e-desta-clinica` R1 "Uma conta,
 * uma chave" e "A escolha sobrevive à troca", R4, R5 LG-7, R7; ticket T3).
 *
 * Seams: a HTTP da API (as rotas do Operador, de verdade, com a sessão do
 * painel) e os repositórios sobre Postgres real (gatilhos, RLS e as funções
 * SECURITY DEFINER da 0116–0118). O teste de conexão é o do worker (T2), com o
 * MedX FALSO por token: é ele que grava o instantâneo de onde a escolha sai.
 */
const URL_MIG =
  process.env['DATABASE_URL_MIGRATE'] ?? 'postgresql://fir_migrate:fir_local_dev@127.0.0.1:4832/fir'
const SENHA_OP = 'cinco-pedras-no-caminho'
const SENHA_ADM = 'uma-senha-de-clinica-boa'

const sufixo = randomBytes(4).toString('hex')
const USUARIO_OP = `painel.medx.${sufixo}`
const selo = SeloDeIntegracoes.doAmbiente()
const abertura = AberturaDeIntegracoes.doAmbiente()
const impressoes = ImpressoesDeIntegracoes.doAmbiente()

let app: NestFastifyApplication
let migrate: pg.Client
let banco: BancoService
let operador: string
let painel: string
const clinicas: { id: string; codigo: string }[] = []
const grupos: string[] = []
const tokens: string[] = []
const unidadesVistas: { id: string; documento: string | null }[] = []

// --- o MedX falso: cada token é um usuário de uma conta ----------------------
type ContaFalsa = { usuario: number; unidades: Record<string, unknown>[]; setores: Record<string, unknown>[] }
const porToken = new Map<string, ContaFalsa>()
const transporte: Transporte = async (p) => {
  const token = p.caminho === '/token' ? String((p.corpo as { integrationToken: string }).integrationToken) : String(p.bearer).slice(4)
  const conta = porToken.get(token)
  if (conta === undefined) throw new ErroDoMedx('recusada')
  if (p.caminho === '/token') {
    return JSON.stringify({ accessToken: `jwt-${token}`, expiresInSeconds: 900, scope: 'agenda:read contatos:details:read financas:read lancamentos:read' })
  }
  if (p.caminho === '/agenda/usuario-atual') return JSON.stringify({ id: conta.usuario, nome: 'Integração FIR' })
  if (p.caminho === '/financas/unidades') return JSON.stringify({ unidades: conta.unidades, page: { hasMore: false } })
  if (p.caminho === '/agenda/setores') return JSON.stringify({ items: conta.setores, page: { limit: 100, hasMore: false, nextCursor: null, total: null }, meta: { requestId: 'falso', generatedAt: '2026-01-01T00:00:00-03:00' } })
  if (p.caminho === '/agenda/catalogos') return JSON.stringify({ status: [{ id: 0, nome: 'Agendado' }] })
  throw new Error(`rota inesperada ${p.caminho}`)
}
let idSeguinte = 5_000_000 + randomBytes(2).readUInt16BE(0) * 100
const novoId = () => ++idSeguinte
function unidade(nome: string): Record<string, unknown> {
  const id = novoId()
  const documento = String(randomBytes(6).readUIntBE(0, 6)).padStart(14, '0')
  unidadesVistas.push({ id: String(id), documento })
  return { id, nome, municipio: 'Juazeiro', uf: 'BA', razaoSocial: `${nome} Ltda`, documento }
}
const contaFalsa = (nomes: string[]): ContaFalsa => ({
  usuario: novoId(),
  unidades: nomes.map((n) => unidade(n)),
  setores: nomes.map((n) => ({ id: novoId(), nome: n })),
})
const outroUsuario = (c: ContaFalsa): ContaFalsa => ({ usuario: novoId(), unidades: c.unidades, setores: c.setores })
function token(conta: ContaFalsa): string {
  const t = `medx_${randomBytes(18).toString('hex')}`
  porToken.set(t, conta)
  tokens.push(t)
  return t
}
const idDe = (x: Record<string, unknown>) => String(x['id'])

const generosos = () => ({ curto: new LimitePorOrigem(1000, 60_000), longo: new LimitePorOrigem(1000, 3_600_000) })
const leitor = new LeitorDoMedx(transporte)
/** O "Testar conexão" do worker (T2), sem a fila. */
const testar = (clinica: string) =>
  new TesteDeConexao(banco, abertura, leitor, impressoes, generosos()).executar(clinicaIdDeFonteConfiavel(clinica))

// --- a HTTP --------------------------------------------------------------------
const cookies = (r: { headers: Record<string, string> }): string =>
  ((v: unknown) => (Array.isArray(v) ? (v as string[]) : typeof v === 'string' ? [v] : []))(r.headers['set-cookie'])
    .map((c) => c.split(';')[0]!)
    .join('; ')
const http = () => request(app.getHttpServer())
const rota = (id: string, resto = '') => `/v1/superadmin/clinicas/${id}/integracoes${resto}`
const termo = { assinadoEm: '2026-11-24', assinadoPor: 'Dra. Responsável', versao: 'v2' }
const autorizacao = { titularNome: 'Dra. Titular', assinadaPor: 'Dra. Titular', assinadaEm: '2026-11-24', versao: 'v2' }
const confirmacao = { confirmadaPor: 'Dra. Titular, por telefone', confirmadaEm: '2026-11-24' }

async function novaClinica(): Promise<string> {
  const codigo = `pmedx-${sufixo}-${clinicas.length}`
  const r = await http()
    .post('/v1/superadmin/clinicas')
    .set('Cookie', painel)
    .send({ codigo, nome: `Clínica Painel ${sufixo} ${clinicas.length}`, fuso: 'America/Bahia', admin: { nome: 'Dra. Teste', usuario: 'teste' } })
    .expect(201)
  clinicas.push({ id: r.body.id as string, codigo })
  return r.body.id as string
}
async function novoGrupo(): Promise<string> {
  await declararAtorSistema(migrate)
  const id = (await migrate.query<{ id: string }>('INSERT INTO grupos (nome) VALUES ($1) RETURNING id', [`Grupo T3 ${sufixo}`])).rows[0]!.id
  grupos.push(id)
  return id
}
async function entrar(clinica: string, grupo: string): Promise<void> {
  await migrate.query(`SELECT set_config('app.pessoa_id', $1, false)`, [`operador:${operador}`])
  await migrate.query('INSERT INTO participacao_clinica_grupo (clinica_id, grupo_id, adicionado_por) VALUES ($1, $2, $3)', [clinica, grupo, operador])
  await declararAtorSistema(migrate)
}
const nomeDa = async (clinica: string) =>
  (await migrate.query<{ nome: string }>('SELECT nome FROM clinicas WHERE id = $1', [clinica])).rows[0]!.nome

/** Cola a chave, registra o termo e testa (verde). */
async function prontaComChave(chave: string): Promise<string> {
  const id = await novaClinica()
  await http().put(rota(id, '/chave')).set('Cookie', painel).send({ chave }).expect(200)
  await http().put(rota(id, '/termo')).set('Cookie', painel).send(termo).expect(200)
  expect(await testar(id)).toBe('ok')
  return id
}

type Linha = {
  conta_do_medx_id: string | null
  escolha_id: string | null
  unidade_externa_id: string | null
  impressao_da_unidade: string | null
  setor_id: string | null
  impressao_da_chave: string | null
  verificacao: string
  agenda_ligada: boolean
  autorizacao_conta_do_medx_id: string | null
  segredo_cifrado: Buffer | null
  segredo_versao: number | null
}
const linha = async (clinica: string): Promise<Linha> =>
  (
    await migrate.query<Linha>(
      `SELECT conta_do_medx_id, escolha_id, unidade_externa_id::text AS unidade_externa_id, impressao_da_unidade,
              setor_id::text AS setor_id, impressao_da_chave, verificacao, agenda_ligada, autorizacao_conta_do_medx_id,
              segredo_cifrado, segredo_versao
         FROM integracoes_da_clinica WHERE clinica_id = $1`,
      [clinica],
    )
  ).rows[0]!
const instantaneo = async (clinica: string) =>
  (await migrate.query('SELECT 1 FROM catalogo_do_teste WHERE clinica_id = $1', [clinica])).rowCount ?? 0

/** Um cartão do MedX (T4 o criará) com a escolha que o trouxe. */
async function cartaoDaEscolha(clinica: string, escolhaId: string, status: 'aberta' | 'concluida'): Promise<string> {
  await declararAtorSistema(migrate)
  const pessoa = (await migrate.query<{ id: string }>('SELECT id FROM pessoas WHERE clinica_id = $1 LIMIT 1', [clinica])).rows[0]!.id
  const tarefa = (
    await migrate.query<{ id: string }>(
      `INSERT INTO tarefas (clinica_id, solicitante_id, responsavel_id, descricao, prazo, status, concluida_em)
       VALUES ($1, $2, $2, 'Confirmar consulta', '2026-12-01', $3::status_de_tarefa,
               CASE WHEN $3::status_de_tarefa = 'concluida' THEN now() END)
       RETURNING id`,
      [clinica, pessoa, status],
    )
  ).rows[0]!.id
  await migrate.query(
    `INSERT INTO compromissos_externos (clinica_id, provedor, uid_externo, tarefa_id, inicio, visto_em, referencia_cifrada, escolha_id)
     VALUES ($1, 'medx', $2, $3, '2026-12-01T12:00:00Z', now(), '\\x00', $4)`,
    [clinica, `h:${randomBytes(32).toString('hex')}`, tarefa, escolhaId],
  )
  return tarefa
}

// --- o que sai: respostas e log -----------------------------------------------
const saida: string[] = []
const corpos: string[] = []
const guardar = <T extends { body: unknown }>(r: T): T => {
  corpos.push(JSON.stringify(r.body))
  return r
}

beforeAll(async () => {
  for (const nivel of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, nivel).mockImplementation((...a: unknown[]) => {
      saida.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))
    })
  }
  for (const fluxo of [process.stdout, process.stderr]) {
    const original = fluxo.write.bind(fluxo)
    vi.spyOn(fluxo, 'write').mockImplementation(((pedaco: unknown, ...resto: unknown[]) => {
      saida.push(String(pedaco))
      return (original as (...a: unknown[]) => boolean)(pedaco, ...resto)
    }) as typeof fluxo.write)
  }
  migrate = new pg.Client({ connectionString: URL_MIG })
  await migrate.connect()
  await declararAtorSistema(migrate)
  operador = (
    await migrate.query<{ id: string }>(`INSERT INTO operadores (usuario, nome, senha_hash) VALUES ($1, 'Dono', $2) RETURNING id`, [
      USUARIO_OP,
      await hashDeSenha(SENHA_OP),
    ])
  ).rows[0]!.id
  banco = new BancoService()
  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PEDIDO_DE_TESTE_DE_INTEGRACAO)
    .useValue({ pedir: async () => undefined })
    .compile()
  app = mod.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
  await registrarCookie(app)
  await app.init()
  await app.getHttpAdapter().getInstance().ready()
  painel = cookies(await http().post('/v1/superadmin/entrar').send({ usuario: USUARIO_OP, senha: SENHA_OP }).expect(200))
})

afterAll(async () => {
  vi.restoreAllMocks()
  await declararAtorSistema(migrate)
  const contas = await migrate.query<{ id: string }>(
    `SELECT conta_do_medx_id AS id FROM impressoes_da_conta_do_medx WHERE impressao_da_unidade = ANY($1)
     UNION SELECT id FROM contas_do_medx WHERE impressao_da_chave_vigente = ANY($2)`,
    [unidadesVistas.map((u) => impressoes.daUnidade('medx', u.id, u.documento, '0')), tokens.map((t) => selo.impressao('medx', t))],
  )
  for (const c of clinicas) await apagarClinicaDeTeste(migrate, c.id)
  for (const g of grupos) await migrate.query('DELETE FROM grupos WHERE id = $1', [g])
  await migrate.query('DELETE FROM contas_do_medx WHERE id = ANY($1::uuid[])', [contas.rows.map((r) => r.id)])
  await migrate.query('DELETE FROM tentativas_de_operador WHERE identificador = $1', [USUARIO_OP])
  await apagarOperadorDeTeste(migrate, operador)
  await migrate.end()
  await banco.onModuleDestroy()
  await app.close()
})

describe('PUT escolha: só o que o último teste verde da chave atual viu (R4, R9, SG-6)', () => {
  it('antes do teste verde, 409; depois, grava COPIANDO do instantâneo, e o instantâneo sai', async () => {
    const conta = contaFalsa(['Clínica Norte', 'Clínica Sul'])
    const id = await novaClinica()
    await http().put(rota(id, '/chave')).set('Cookie', painel).send({ chave: token(conta) }).expect(200)
    const cedo = await http()
      .put(rota(id, '/escolha'))
      .set('Cookie', painel)
      .send({ unidadeId: idDe(conta.unidades[0]!), setorId: idDe(conta.setores[0]!) })
      .expect(409)
    expect(cedo.body.message).toMatch(/Testar conexão/)

    expect(await testar(id)).toBe('ok')
    const cat = guardar(await http().get(rota(id, '/catalogo')).set('Cookie', painel).expect(200))
    expect(cat.body.unidades.map((u: { id: string }) => u.id)).toEqual(conta.unidades.map(idDe).sort())
    expect(cat.body.unidades[0]).toEqual({
      id: idDe(conta.unidades[0]!),
      nome: 'Clínica Norte',
      cidade: 'Juazeiro - BA',
      // Os nomes distinguem: a razão social não aparece (LG R-4).
      razaoSocial: null,
      tomadaPor: null,
      indisponivel: false,
    })
    expect(JSON.stringify(cat.body)).not.toMatch(/documento|impressao|[0-9a-f]{64}/)

    const r = guardar(
      await http()
        .put(rota(id, '/escolha'))
        .set('Cookie', painel)
        .send({ unidadeId: idDe(conta.unidades[1]!), setorId: idDe(conta.setores[1]!) })
        .expect(200),
    )
    expect(r.body.avisoDasMetas).toBeNull()
    expect(r.body.escolhaAnterior).toBeNull()
    expect(r.body.integracao.escolha).toMatchObject({
      unidade: { id: idDe(conta.unidades[1]!), nome: 'Clínica Sul', cidade: 'Juazeiro - BA' },
      setor: { id: idDe(conta.setores[1]!), nome: 'Clínica Sul' },
    })
    const l = await linha(id)
    const u1 = unidadesVistas.find((u) => u.id === idDe(conta.unidades[1]!))!
    expect(l.impressao_da_unidade).toBe(impressoes.daUnidade('medx', u1.id, u1.documento, '0'))
    expect(l.escolha_id).toBe(r.body.integracao.escolha.escolhaId)
    expect(await instantaneo(id)).toBe(0)
  })

  it('id que o teste não viu, instantâneo de outra chave ou de mais de 24 h: 422 com mensagem fixa, e nada muda', async () => {
    const conta = contaFalsa(['Unidade A'])
    const outra = contaFalsa(['Unidade de outra conta'])
    const id = await prontaComChave(token(conta))
    const antes = await linha(id)
    const fora = [
      { unidadeId: idDe(outra.unidades[0]!), setorId: null },
      { unidadeId: null, setorId: idDe(outra.setores[0]!) },
      { unidadeId: idDe(conta.unidades[0]!), setorId: idDe(outra.setores[0]!) },
      // O setor com o id de uma UNIDADE vista: o tipo também conta.
      { unidadeId: null, setorId: idDe(conta.unidades[0]!) },
    ]
    const mensagens = new Set<string>()
    for (const corpo of fora) {
      const r = guardar(await http().put(rota(id, '/escolha')).set('Cookie', painel).send(corpo).expect(422))
      mensagens.add(r.body.message as string)
    }
    expect(mensagens.size).toBe(1)

    // O instantâneo de outra chave (a coluna existe para isto) não serve.
    await declararAtorSistema(migrate)
    await migrate.query(`UPDATE catalogo_do_teste SET impressao_da_chave = $2 WHERE clinica_id = $1`, [id, 'f'.repeat(64)])
    await http().put(rota(id, '/escolha')).set('Cookie', painel).send({ unidadeId: idDe(conta.unidades[0]!), setorId: null }).expect(422)
    // Nem o de mais de 24 h (R9: as rotas do painel só leem o de menos de 24 h).
    await migrate.query(`UPDATE catalogo_do_teste SET impressao_da_chave = $2, testado_em = now() - interval '25 hours' WHERE clinica_id = $1`, [
      id,
      antes.impressao_da_chave,
    ])
    await http().put(rota(id, '/escolha')).set('Cookie', painel).send({ unidadeId: idDe(conta.unidades[0]!), setorId: null }).expect(422)
    expect((await http().get(rota(id, '/catalogo')).set('Cookie', painel).expect(200)).body).toEqual({ testadoEm: null, unidades: [], setores: [] })
    expect(await linha(id)).toEqual(antes)

    // Corpo sem nada escolhido, ou com campo a mais: 400.
    await http().put(rota(id, '/escolha')).set('Cookie', painel).send({ unidadeId: null, setorId: null }).expect(400)
    await http()
      .put(rota(id, '/escolha'))
      .set('Cookie', painel)
      .send({ unidadeId: idDe(conta.unidades[0]!), setorId: null, impressaoDaUnidade: 'a'.repeat(64) })
      .expect(400)
  })

  it('trocar a unidade ou o setor exige a confirmação do titular; com ela, vai para a trilha e avisa das metas (R7, NG-4, LG-7)', async () => {
    const conta = contaFalsa(['Centro', 'Bairro'])
    const id = await prontaComChave(token(conta))
    const primeira = await http()
      .put(rota(id, '/escolha'))
      .set('Cookie', painel)
      .send({ unidadeId: idDe(conta.unidades[0]!), setorId: idDe(conta.setores[0]!) })
      .expect(200)
    const escolhaAntiga = primeira.body.integracao.escolha.escolhaId as string
    await cartaoDaEscolha(id, escolhaAntiga, 'aberta')
    await cartaoDaEscolha(id, escolhaAntiga, 'concluida')

    expect(await testar(id)).toBe('ok')
    const antes = await linha(id)
    const troca = { unidadeId: idDe(conta.unidades[1]!), setorId: idDe(conta.setores[1]!) }
    const sem = guardar(await http().put(rota(id, '/escolha')).set('Cookie', painel).send(troca).expect(409))
    expect(sem.body.message).toMatch(/confirmação do titular/)
    expect(await linha(id)).toEqual(antes)

    const r = guardar(
      await http()
        .put(rota(id, '/escolha'))
        .set('Cookie', painel)
        .send({ ...troca, confirmacaoDoTitular: confirmacao })
        .expect(200),
    )
    expect(r.body.avisoDasMetas).toBe('As metas medidas pelo MedX serão recalculadas com Bairro. Meses anteriores podem mudar.')
    expect(r.body.escolhaAnterior).toEqual({ escolhaId: escolhaAntiga, cartoesAbertos: 1 })
    expect(r.body.integracao.escolha.escolhaId).not.toBe(escolhaAntiga)

    const trilha = await migrate.query<{ motivo: string | null; de: string; para: string }>(
      `SELECT motivo, de::text AS de, para::text AS para FROM auditoria
        WHERE clinica_id = $1 AND entidade = 'integracoes_da_clinica' AND para ? 'escolha_id' ORDER BY id DESC LIMIT 1`,
      [id],
    )
    expect(trilha.rows[0]!.motivo).toContain('Dra. Titular, por telefone')
    expect(trilha.rows[0]!.motivo).toContain('2026-11-24')
    expect(trilha.rows[0]!.de).toContain('Centro')
    expect(trilha.rows[0]!.para).toContain('Bairro')

    // Só o setor muda: confirmação também, e sem aviso das metas (a unidade é a mesma).
    expect(await testar(id)).toBe('ok')
    const soSetor = { unidadeId: idDe(conta.unidades[1]!), setorId: idDe(conta.setores[0]!) }
    await http().put(rota(id, '/escolha')).set('Cookie', painel).send(soSetor).expect(409)
    const s = await http()
      .put(rota(id, '/escolha'))
      .set('Cookie', painel)
      .send({ ...soSetor, confirmacaoDoTitular: confirmacao })
      .expect(200)
    expect(s.body.avisoDasMetas).toBeNull()
  })
})

describe('exclusividade e a conta no grupo (R2, R4; SG-4)', () => {
  it('a unidade de outra clínica do grupo aparece com o nome dela; escolher a mesma é 409 sem detail do 23505', async () => {
    const g = await novoGrupo()
    const conta = contaFalsa(['Matriz', 'Filial'])
    const k = token(conta)
    const a = await prontaComChave(k)
    await entrar(a, g)
    await http()
      .put(rota(a, '/escolha'))
      .set('Cookie', painel)
      .send({ unidadeId: idDe(conta.unidades[0]!), setorId: idDe(conta.setores[0]!) })
      .expect(200)
    const b = await novaClinica()
    await entrar(b, g)
    await http().put(rota(b, '/chave')).set('Cookie', painel).send({ chave: k }).expect(200)
    expect(await testar(b)).toBe('ok')

    const lido = await http().get(rota(b)).set('Cookie', painel).expect(200)
    expect(lido.body.contaNoGrupo).toBe(`Esta conta do MedX já é usada em ${await nomeDa(a)}, do mesmo grupo.`)
    const cat = await http().get(rota(b, '/catalogo')).set('Cookie', painel).expect(200)
    expect(cat.body.unidades.find((u: { id: string }) => u.id === idDe(conta.unidades[0]!))).toMatchObject({
      tomadaPor: await nomeDa(a),
      indisponivel: true,
    })

    const antes = saida.length
    const unidadeTomada = guardar(
      await http()
        .put(rota(b, '/escolha'))
        .set('Cookie', painel)
        .send({ unidadeId: idDe(conta.unidades[0]!), setorId: idDe(conta.setores[1]!) })
        .expect(409),
    )
    expect(unidadeTomada.body.message).toBe('Esta clínica do MedX já é de outra clínica.')
    const setorTomado = guardar(
      await http()
        .put(rota(b, '/escolha'))
        .set('Cookie', painel)
        .send({ unidadeId: idDe(conta.unidades[1]!), setorId: idDe(conta.setores[0]!) })
        .expect(409),
    )
    expect(setorTomado.body.message).toBe('Este setor da agenda já é de outra clínica.')
    const log = saida.slice(antes).join('\n')
    for (const texto of [log, ...corpos]) {
      expect(texto).not.toMatch(/Key \(|already exists|duplicate key|escolha_unidade_unica|escolha_setor_unico/)
      expect(texto).not.toContain((await linha(a)).impressao_da_unidade!)
    }

    // A outra unidade e o outro setor, livres, passam.
    await http()
      .put(rota(b, '/escolha'))
      .set('Cookie', painel)
      .send({ unidadeId: idDe(conta.unidades[1]!), setorId: idDe(conta.setores[1]!) })
      .expect(200)
  })
})

describe('PUT autorizacao do titular (R7, SG-11)', () => {
  it('só depois do teste verde, com a conta ATUAL gravada pelo servidor; e então liga', async () => {
    const conta = contaFalsa(['Única'])
    const id = await novaClinica()
    await http().put(rota(id, '/chave')).set('Cookie', painel).send({ chave: token(conta) }).expect(200)
    await http().put(rota(id, '/termo')).set('Cookie', painel).send(termo).expect(200)
    const cedo = await http().put(rota(id, '/autorizacao')).set('Cookie', painel).send(autorizacao).expect(409)
    expect(cedo.body.message).toMatch(/Testar conexão/)
    // A conta não vem do cliente.
    await http()
      .put(rota(id, '/autorizacao'))
      .set('Cookie', painel)
      .send({ ...autorizacao, contaDoMedxId: randomUUID() })
      .expect(400)

    expect(await testar(id)).toBe('ok')
    const r = guardar(await http().put(rota(id, '/autorizacao')).set('Cookie', painel).send(autorizacao).expect(200))
    expect(r.body.autorizacaoDoTitular).toEqual({ ...autorizacao, daContaAtual: true })
    const l = await linha(id)
    expect(l.autorizacao_conta_do_medx_id).toBe(l.conta_do_medx_id)

    // R11.4 fica para o teste seguinte à autorização (nota do T2): uma unidade, um setor.
    expect(await testar(id)).toBe('ok')
    expect((await linha(id)).escolha_id).not.toBeNull()
    await http().put(rota(id, '/ligacoes')).set('Cookie', painel).send({ agenda: true, faturamento: true }).expect(200)
  })
})

describe('Trocar a chave da conta (R1 "Uma conta, uma chave", "A escolha sobrevive à troca"; SG-10)', () => {
  async function duasClinicasNaConta() {
    const g = await novoGrupo()
    const conta = contaFalsa(['Alfa', 'Beta'])
    const k1 = token(conta)
    const a = await prontaComChave(k1)
    await entrar(a, g)
    const b = await novaClinica()
    await entrar(b, g)
    await http().put(rota(b, '/chave')).set('Cookie', painel).send({ chave: k1 }).expect(200)
    await http().put(rota(b, '/termo')).set('Cookie', painel).send(termo).expect(200)
    expect(await testar(b)).toBe('ok')
    return { g, conta, k1, a, b }
  }

  it('mantém a conta e a escolha, volta a "não verificada", pausa as outras; o teste verde propaga para elas', async () => {
    const { conta, a, b } = await duasClinicasNaConta()
    await http().put(rota(a, '/escolha')).set('Cookie', painel).send({ unidadeId: idDe(conta.unidades[0]!), setorId: idDe(conta.setores[0]!) }).expect(200)
    await http().put(rota(a, '/autorizacao')).set('Cookie', painel).send(autorizacao).expect(200)
    await http().put(rota(a, '/ligacoes')).set('Cookie', painel).send({ agenda: true, faturamento: false }).expect(200)
    await http().put(rota(b, '/escolha')).set('Cookie', painel).send({ unidadeId: idDe(conta.unidades[1]!), setorId: idDe(conta.setores[1]!) }).expect(200)
    const antesA = await linha(a)
    const antesB = await linha(b)

    const k2 = token(outroUsuario(conta))
    const r = guardar(await http().put(rota(a, '/chave-da-conta')).set('Cookie', painel).send({ chave: k2 }).expect(200))
    expect(JSON.stringify(r.body)).not.toContain(k2.slice(0, 20))
    expect(r.body).toMatchObject({ estado: 'nao_verificada', finalDaChave: k2.slice(-4), ligadoAgenda: false })
    const depoisA = await linha(a)
    expect(depoisA).toMatchObject({
      conta_do_medx_id: antesA.conta_do_medx_id,
      escolha_id: antesA.escolha_id,
      autorizacao_conta_do_medx_id: antesA.conta_do_medx_id,
      verificacao: 'nao_verificada',
      impressao_da_chave: selo.impressao('medx', k2),
    })
    expect(abertura.abrir(a, 'medx', depoisA.segredo_cifrado!, depoisA.segredo_versao!)).toBe(k2)
    // B não foi tocada pela API, e pausa por derivação: a chave dela não é a vigente.
    expect(await linha(b)).toEqual(antesB)
    expect((await http().get(rota(b)).set('Cookie', painel).expect(200)).body.contaNoGrupo).toBeNull()

    expect(await testar(a)).toBe('ok')
    const finalA = await linha(a)
    expect(finalA).toMatchObject({ conta_do_medx_id: antesA.conta_do_medx_id, escolha_id: antesA.escolha_id, verificacao: 'ok' })
    const finalB = await linha(b)
    expect(finalB).toMatchObject({ conta_do_medx_id: antesB.conta_do_medx_id, escolha_id: antesB.escolha_id, impressao_da_chave: selo.impressao('medx', k2) })
    expect(abertura.abrir(b, 'medx', finalB.segredo_cifrado!, finalB.segredo_versao!)).toBe(k2)
  })

  it('enquanto a troca não propaga, a clínica pausada não grava escolha: 409 com a mensagem única do gatilho', async () => {
    const { conta, a, b } = await duasClinicasNaConta()
    await http().put(rota(a, '/chave-da-conta')).set('Cookie', painel).send({ chave: token(outroUsuario(conta)) }).expect(200)
    const antes = saida.length
    const r = guardar(
      await http()
        .put(rota(b, '/escolha'))
        .set('Cookie', painel)
        .send({ unidadeId: idDe(conta.unidades[1]!), setorId: idDe(conta.setores[1]!) })
        .expect(409),
    )
    expect(r.body.message).toBe('Esta conta do MedX não pode ser usada nesta clínica.')
    expect((await linha(b)).escolha_id).toBeNull()
    expect(saida.slice(antes).join('\n')).not.toMatch(/conta_do_medx_outra_chave|já está ligada com outra chave/)
  })

  it('sem conta, 409; a chave vigente de OUTRA conta em uso, 409; nada muda', async () => {
    const semConta = await novaClinica()
    await http().put(rota(semConta, '/chave')).set('Cookie', painel).send({ chave: token(contaFalsa(['X'])) }).expect(200)
    const r = await http().put(rota(semConta, '/chave-da-conta')).set('Cookie', painel).send({ chave: token(contaFalsa(['Y'])) }).expect(409)
    expect(r.body.message).toMatch(/Cole a chave e use Testar conexão/)

    const kx = token(contaFalsa(['Conta X']))
    await prontaComChave(kx)
    const y = await prontaComChave(token(contaFalsa(['Conta Y'])))
    const antes = await linha(y)
    const outra = guardar(await http().put(rota(y, '/chave-da-conta')).set('Cookie', painel).send({ chave: kx }).expect(409))
    expect(outra.body.message).toBe('Esta chave é de outra conta do MedX. Nada foi trocado nas outras clínicas.')
    expect(await linha(y)).toEqual(antes)
  })
})

describe('Marcar escolha como errada (LG-7)', () => {
  it('os cartões ABERTOS da escolha anterior vão para a revisão da clínica; nada some; marcar de novo não duplica', async () => {
    const conta = contaFalsa(['Um', 'Dois'])
    const id = await prontaComChave(token(conta))
    const primeira = await http()
      .put(rota(id, '/escolha'))
      .set('Cookie', painel)
      .send({ unidadeId: idDe(conta.unidades[0]!), setorId: idDe(conta.setores[0]!) })
      .expect(200)
    const errada = primeira.body.integracao.escolha.escolhaId as string
    const aberta = await cartaoDaEscolha(id, errada, 'aberta')
    await cartaoDaEscolha(id, errada, 'concluida')

    // A ativa não se marca.
    const ativa = await http().put(rota(id, `/escolhas/${errada}/errada`)).set('Cookie', painel).send({ motivo: 'Setor errado' }).expect(409)
    expect(ativa.body.message).toMatch(/Troque a escolha/)

    expect(await testar(id)).toBe('ok')
    await http()
      .put(rota(id, '/escolha'))
      .set('Cookie', painel)
      .send({ unidadeId: idDe(conta.unidades[1]!), setorId: idDe(conta.setores[1]!), confirmacaoDoTitular: confirmacao })
      .expect(200)

    for (let i = 0; i < 3; i++) {
      const r = await http().put(rota(id, `/escolhas/${errada}/errada`)).set('Cookie', painel).send({ motivo: 'Setor errado' }).expect(200)
      expect(r.body).toEqual({ escolhaId: errada, cartoesEmRevisao: 1 })
    }
    const revisao = await migrate.query<{ tarefa_id: string; decisao: string | null }>(
      'SELECT tarefa_id, decisao FROM cartoes_em_revisao_do_medx WHERE clinica_id = $1',
      [id],
    )
    expect(revisao.rows).toEqual([{ tarefa_id: aberta, decisao: null }])
    const tarefa = await migrate.query('SELECT status, excluida_em FROM tarefas WHERE id = $1', [aberta])
    expect(tarefa.rows[0]).toEqual({ status: 'aberta', excluida_em: null })
    const marcada = await migrate.query('SELECT motivo FROM escolhas_erradas_do_medx WHERE clinica_id = $1', [id])
    expect(marcada.rows).toEqual([{ motivo: 'Setor errado' }])

    // Escolha que não é desta clínica: 404; id que não é uuid: 404; sem motivo: 400.
    await http().put(rota(id, `/escolhas/${randomUUID()}/errada`)).set('Cookie', painel).send({ motivo: 'x' }).expect(404)
    await http().put(rota(id, '/escolhas/nao-e-uuid/errada')).set('Cookie', painel).send({ motivo: 'x' }).expect(404)
    await http().put(rota(id, `/escolhas/${errada}/errada`)).set('Cookie', painel).send({}).expect(400)
  })

  it('a escolha de OUTRA clínica não se marca por esta (isolamento): 404', async () => {
    const c1 = contaFalsa(['P'])
    const c2 = contaFalsa(['Q', 'R'])
    const x = await prontaComChave(token(c1))
    const y = await prontaComChave(token(c2))
    await http().put(rota(y, '/escolha')).set('Cookie', painel).send({ unidadeId: idDe(c2.unidades[0]!), setorId: idDe(c2.setores[0]!) }).expect(200)
    const escolhaDeY = (await linha(y)).escolha_id!
    expect(await testar(y)).toBe('ok')
    await http()
      .put(rota(y, '/escolha'))
      .set('Cookie', painel)
      .send({ unidadeId: idDe(c2.unidades[1]!), setorId: idDe(c2.setores[1]!), confirmacaoDoTitular: confirmacao })
      .expect(200)
    await http().put(rota(x, `/escolhas/${escolhaDeY}/errada`)).set('Cookie', painel).send({ motivo: 'x' }).expect(404)
    await http().put(rota(y, `/escolhas/${escolhaDeY}/errada`)).set('Cookie', painel).send({ motivo: 'x' }).expect(200)
  })
})

describe('acesso (A.10)', () => {
  it('a sessão de clínica não alcança nenhuma rota do painel do MedX', async () => {
    const id = await novaClinica()
    const codigo = clinicas.find((c) => c.id === id)!.codigo
    await declararAtorSistema(migrate)
    await migrate.query(
      `UPDATE pessoas SET senha_hash = $2, senha_provisoria = false, senha_provisoria_expira_em = NULL
        WHERE clinica_id = $1 AND usuario = 'teste'`,
      [id, await hashDeSenha(SENHA_ADM)],
    )
    const sessao = cookies(await http().post('/v1/entrar').send({ clinica: codigo, usuario: 'teste', senha: SENHA_ADM }).expect(200))
    // A sessão vale na clínica...
    await http().get('/v1/hoje').set('Cookie', sessao).expect(200)
    // ...e nenhuma rota do Operador responde a ela.
    const u = randomUUID()
    await http().get(rota(id)).set('Cookie', sessao).expect(404)
    await http().get(rota(id, '/catalogo')).set('Cookie', sessao).expect(404)
    await http().put(rota(id, '/escolha')).set('Cookie', sessao).send({ unidadeId: '1', setorId: '1' }).expect(404)
    await http().put(rota(id, '/autorizacao')).set('Cookie', sessao).send(autorizacao).expect(404)
    await http().put(rota(id, '/chave-da-conta')).set('Cookie', sessao).send({ chave: `medx_${randomBytes(20).toString('hex')}` }).expect(404)
    await http().put(rota(id, `/escolhas/${u}/errada`)).set('Cookie', sessao).send({ motivo: 'x' }).expect(404)
    // E sem sessão nenhuma, também não.
    await http().get(rota(id, '/catalogo')).expect(404)
  })

  it('nenhuma resposta guardada traz impressão, documento ou detail de erro do banco', () => {
    const tudo = corpos.join('\n')
    expect(corpos.length).toBeGreaterThan(5)
    expect(tudo).not.toMatch(/[0-9a-f]{64}|Key \(|already exists|violates/)
    for (const u of unidadesVistas) if (u.documento) expect(tudo).not.toContain(u.documento)
    for (const t of tokens) expect(tudo).not.toContain(t)
  })
})
