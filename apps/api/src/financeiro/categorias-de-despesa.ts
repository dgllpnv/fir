import type {
  CategoriaDeDespesaNaLista,
  CriarCategoriaDeDespesa,
  EditarCategoriaDeDespesa,
} from '@fir/contracts'
import { CATEGORIAS_DESP, type CategoriaDaClinica, categoriasEmOrdem } from '@fir/domain'
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import type pg from 'pg'
import { type Ator, pessoaDoAtor } from '../banco/ator'
import { BancoService } from '../banco/banco.service'
import type { ClinicaId } from '../banco/clinica-id'

/**
 * **CATEGORIAS DE DESPESA DA CLÍNICA** (pedido da diretoria, 11/12/2026; ADR
 * 2026-12-11). As dez de `CATEGORIAS_DESP` continuam fixas; a clínica inclui
 * outras, cada uma fixa ou variável. Quem inclui e (des)ativa é
 * `contas.gerir` (a rota cobra), como as categorias de entrada.
 *
 * A conta guarda o NOME da categoria (`contas_a_pagar.categoria` é `text`
 * desde a 0009), então a categoria não se renomeia nem se exclui (0128).
 */

type Contexto = { readonly clinicaId: ClinicaId; readonly ator: Ator }

type LinhaDaClinica = { id: string; nome: string; tipo: 'fixa' | 'variavel'; ativa: boolean }

/** As categorias que a clínica incluiu, ativas e desativadas (com o id, para o filtro do relatório 10). */
export async function categoriasComId(c: pg.PoolClient, clinicaId: string): Promise<LinhaDaClinica[]> {
  const r = await c.query<LinhaDaClinica>(
    `SELECT id, nome, tipo, ativa FROM categorias_de_despesa
      WHERE clinica_id = $1 ORDER BY nome_chave`,
    [clinicaId],
  )
  return r.rows
}

/**
 * Para a Visão do mês e o tipo da conta: TODAS as da clínica, inclusive as
 * desativadas — a conta antiga continua contando na linha dela.
 */
export async function categoriasDaClinica(
  c: pg.PoolClient,
  clinicaId: string,
): Promise<CategoriaDaClinica[]> {
  return (await categoriasComId(c, clinicaId)).map((x) => ({ nome: x.nome, tipo: x.tipo }))
}

/**
 * A categoria que uma conta pode gravar: uma das dez, ou uma da clínica
 * ATIVA. A exceção é a categoria que a conta JÁ TEM — editar a descrição de
 * uma conta antiga não pode exigir trocar a categoria que foi desativada.
 */
export async function exigirCategoriaDeConta(
  c: pg.PoolClient,
  clinicaId: string,
  nome: string,
  atual: string | null = null,
): Promise<void> {
  if (CATEGORIAS_DESP.some((x) => x.nome === nome) || nome === atual) return
  const r = await c.query(
    `SELECT 1 FROM categorias_de_despesa WHERE clinica_id = $1 AND nome = $2 AND ativa`,
    [clinicaId, nome],
  )
  if (r.rowCount === 0) throw new BadRequestException('Escolha uma categoria da lista.')
}

const ehNomeRepetido = (e: unknown): boolean =>
  typeof e === 'object' &&
  e !== null &&
  (e as { code?: string }).code === '23505' &&
  (e as { constraint?: string }).constraint === 'categoria_de_despesa_nome_unico'

@Injectable()
export class CategoriasDeDespesaService {
  // `@Inject` explícito: o esbuild não emite `design:paramtypes`.
  constructor(@Inject(BancoService) private readonly banco: BancoService) {}

  /** As dez fixas e as da clínica, na ordem em que a tela agrupa. */
  async listar(ctx: Contexto): Promise<CategoriaDeDespesaNaLista[]> {
    return this.banco.naClinica(ctx.clinicaId, ctx.ator, async (c) => {
      const linhas = await categoriasComId(c, ctx.clinicaId)
      const porNome = new Map(linhas.map((x) => [x.nome, x]))
      return categoriasEmOrdem(linhas).map((x) => {
        const d = x.daClinica ? porNome.get(x.nome) : undefined
        return { ...x, id: d?.id ?? null, ativa: d?.ativa ?? true }
      })
    })
  }

  async criar(ctx: Contexto, dados: CriarCategoriaDeDespesa): Promise<CategoriaDeDespesaNaLista> {
    return this.banco.naClinica(ctx.clinicaId, ctx.ator, async (c) => {
      // O mesmo nome de uma das dez — com ou sem acento e caixa — não entra:
      // seriam duas linhas "Marketing" na Visão do mês.
      const fixa = await c.query(
        `SELECT 1 FROM unnest($1::text[]) f WHERE normalizar_nome(f) = normalizar_nome($2)`,
        [CATEGORIAS_DESP.map((x) => x.nome), dados.nome],
      )
      if ((fixa.rowCount ?? 0) > 0) {
        throw new ConflictException('Essa categoria já existe na lista padrão.')
      }
      try {
        const r = await c.query<LinhaDaClinica>(
          `INSERT INTO categorias_de_despesa (clinica_id, nome, tipo, criada_por)
           VALUES ($1, $2, $3, $4) RETURNING id, nome, tipo, ativa`,
          [ctx.clinicaId, dados.nome, dados.tipo, pessoaDoAtor(ctx.ator)],
        )
        const x = r.rows[0]!
        return { ...x, desc: '', daClinica: true }
      } catch (e) {
        if (ehNomeRepetido(e)) throw new ConflictException('Já existe uma categoria com este nome.')
        throw e
      }
    })
  }

  async editar(
    ctx: Contexto,
    id: string,
    dados: EditarCategoriaDeDespesa,
  ): Promise<CategoriaDeDespesaNaLista> {
    return this.banco.naClinica(ctx.clinicaId, ctx.ator, async (c) => {
      const r = await c.query<LinhaDaClinica>(
        `UPDATE categorias_de_despesa SET ativa = $2
          WHERE id = $1 AND clinica_id = $3
        RETURNING id, nome, tipo, ativa`,
        [id, dados.ativa, ctx.clinicaId],
      )
      const x = r.rows[0]
      if (x === undefined) throw new NotFoundException('Categoria não encontrada.')
      return { ...x, desc: '', daClinica: true }
    })
  }
}
