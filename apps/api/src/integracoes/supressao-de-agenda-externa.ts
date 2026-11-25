import type pg from 'pg'
import { ImpressoesDeIntegracoes } from './cofre-de-integracoes'

/**
 * A SUPRESSÃO POR TELEFONE E POR NOME (spec `medx-o-que-e-desta-clinica` R8,
 * LG-8): quando o titular pede para sair, o HMAC do telefone e do nome dele
 * fica gravado, para que nenhuma agenda externa o recadastre — nem depois de
 * anonimizado, nem por uma conta nova do MedX, nem por um id que a FIR nunca
 * viu. Só o HMAC (pepper fora do banco); o telefone e o nome nunca.
 *
 * Roda na transação de quem desativa (`naClinica`, `fir_app`): a RLS põe a
 * linha na clínica certa, e o gatilho da trilha registra (com o HMAC oculto
 * pela denylist). Reentrante: desativar duas vezes não duplica (UNIQUE).
 */
export class SupressaoDeAgendaExterna {
  constructor(private readonly impressoes: ImpressoesDeIntegracoes) {}

  static doAmbiente(): SupressaoDeAgendaExterna {
    return new SupressaoDeAgendaExterna(ImpressoesDeIntegracoes.doAmbiente())
  }

  /** O titular pediu para sair: grava a supressão pelo que houver (telefone válido, nome). */
  async gravar(c: pg.ClientBase, clinicaId: string, pacienteId: string, nome: string, telefone: string | null): Promise<void> {
    const linhas = [
      { tipo: 'telefone', hmac: telefone === null ? null : this.impressoes.supressaoPorTelefone(telefone) },
      { tipo: 'nome', hmac: this.impressoes.supressaoPorNome(nome) },
    ].filter((l): l is { tipo: string; hmac: string } => l.hmac !== null)
    for (const l of linhas) {
      await c.query(
        `INSERT INTO supressoes_de_agenda_externa (clinica_id, tipo, supressao_hmac, paciente_id)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT ON CONSTRAINT supressao_de_agenda_unica DO NOTHING`,
        [clinicaId, l.tipo, l.hmac, pacienteId],
      )
    }
  }

  /**
   * Antes de cadastrar um paciente vindo de agenda externa (R8): o telefone
   * bate com uma supressão ⇒ `'telefone'` (ignorar); só o nome bate ⇒
   * `'nome'` (não cadastra, e a recepção confere: pode ser uma homônima).
   * Roda na transação da conciliação, como `fir_app`, na clínica do contexto:
   * a RLS restringe à clínica, e o filtro é escrito pela segunda camada.
   */
  async consultar(c: pg.ClientBase, nome: string, telefone: string | null): Promise<'telefone' | 'nome' | null> {
    const porTelefone = telefone === null ? null : this.impressoes.supressaoPorTelefone(telefone)
    const porNome = this.impressoes.supressaoPorNome(nome)
    const hmacs = [porTelefone, porNome].filter((h): h is string => h !== null)
    if (hmacs.length === 0) return null
    const r = await c.query<{ tipo: 'telefone' | 'nome' }>(
      `SELECT DISTINCT tipo FROM supressoes_de_agenda_externa
        WHERE clinica_id = app_clinica_id() AND supressao_hmac = ANY($1)`,
      [hmacs],
    )
    const tipos = new Set(r.rows.map((l) => l.tipo))
    if (porTelefone !== null && tipos.has('telefone')) return 'telefone'
    if (porNome !== null && tipos.has('nome')) return 'nome'
    return null
  }

  /** O titular pediu para VOLTAR (reativação reforçada): a supressão dele sai. */
  async apagar(c: pg.ClientBase, pacienteId: string): Promise<void> {
    await c.query('DELETE FROM supressoes_de_agenda_externa WHERE paciente_id = $1', [pacienteId])
  }
}
