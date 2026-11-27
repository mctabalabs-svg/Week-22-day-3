const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  parse,
  handle,
  helpText,
  handleJoin,
  handleBalance,
  handleContribute,
} = require('../bot/chama-commands');

function createJoinPool() {
  const state = {
    invite: { code: 'ABC123', chama_id: 'chama-1', used_at: null },
    chama: { id: 'chama-1', name: 'Mctaba Savings Group' },
    members: [],
    commits: 0,
  };

  return {
    state,
    async connect() {
      return {
        async query(sql, params = []) {
          const query = sql.replace(/\s+/g, ' ').trim();
          if (query === 'BEGIN' || query === 'ROLLBACK') return { rowCount: null, rows: [] };
          if (query === 'COMMIT') {
            state.commits += 1;
            return { rowCount: null, rows: [] };
          }
          if (query.startsWith('SELECT code, chama_id, used_at FROM invites')) {
            return { rows: state.invite?.code === params[0] ? [state.invite] : [] };
          }
          if (query.startsWith('SELECT id, name FROM chamas')) {
            return { rows: [state.chama] };
          }
          if (query.startsWith('SELECT id FROM members WHERE chama_id')) {
            const member = state.members.find(
              (row) => row.chama_id === params[0] && row.phone === params[1]
            );
            return { rowCount: member ? 1 : 0, rows: member ? [member] : [] };
          }
          if (query.startsWith('SELECT COALESCE(MAX(position), 0) + 1')) {
            return { rows: [{ position: state.members.length + 1 }] };
          }
          if (query.startsWith('INSERT INTO members')) {
            const [chama_id, name, phone, position] = params;
            if (state.members.some((row) => row.chama_id === chama_id && row.phone === phone)) {
              return { rowCount: 0, rows: [] };
            }
            const member = { id: `member-${state.members.length + 1}`, chama_id, name, phone, position };
            state.members.push(member);
            return { rowCount: 1, rows: [member] };
          }
          if (query.startsWith('UPDATE invites SET used_at')) {
            state.invite.used_at = new Date();
            return { rowCount: 1, rows: [] };
          }
          throw new Error(`Unexpected query: ${query}`);
        },
        release() {},
      };
    },
  };
}

describe('Chama commands', () => {
  it('parses case-insensitive commands and arguments', () => {
    assert.deepEqual(parse('  join abc123  '), { cmd: 'JOIN', args: ['ABC123'] });
    assert.deepEqual(parse('  '), { cmd: '', args: [] });
  });

  it('returns help text and handles unknown commands', async () => {
    assert.equal(await handle('+254700000001', 'HELP'), helpText());
    assert.equal(await handle('+254700000001', 'OTHER'), 'Unknown command. Send HELP.');
  });

  it('does not add the same member twice when JOIN is redelivered', async () => {
    const database = createJoinPool();

    assert.equal(
      await handleJoin('254700000001', 'ABC123', 'Alice', database),
      'Welcome to Mctaba Savings Group!'
    );
    assert.equal(
      await handleJoin('254700000001', 'ABC123', 'Alice', database),
      'You are already in this chama.'
    );
    assert.equal(database.state.members.length, 1);
    assert.equal(database.state.commits, 1);
  });

  it('formats the open-cycle balance as KES', async () => {
    const database = {
      async query() {
        return {
          rows: [{
            chama_name: 'Mctaba Savings Group',
            cycle_number: 1,
            ends_at: '2026-04-21',
            contribution_amount_cents: 200000,
            contributed_cents: 150000,
            fine_cents: 0,
          }],
        };
      },
    };

    assert.equal(
      await handleBalance('254700000001', database),
      'Mctaba Savings Group\nCycle 1 (ends 2026-04-21)\nContributed: KES 1,500 / 2,000\nFines: KES 0'
    );
  });

  it('creates a pending contribution and triggers one STK push', async () => {
    const calls = [];
    const database = {
      async query(sql, params) {
        calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
        if (sql.includes('FROM members m')) {
          return {
            rows: [{
              member_id: 'member-1',
              chama_id: 'chama-1',
              contribution_amount_cents: 200000,
              cycle_id: 'cycle-1',
            }],
          };
        }
        if (sql.startsWith('INSERT INTO contributions')) {
          return { rows: [{ id: 'contribution-1' }] };
        }
        throw new Error(`Unexpected query: ${sql}`);
      },
      async connect() {
        return {
          async query(sql) {
            if (sql === 'BEGIN' || sql === 'COMMIT') return { rowCount: null, rows: [] };
            if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
            if (sql.includes('SET mpesa_checkout_request_id')) {
              return { rowCount: 1, rows: [{ id: 'contribution-1' }] };
            }
            if (sql.includes('FROM mpesa_callback_inbox')) return { rows: [] };
            throw new Error(`Unexpected transaction query: ${sql}`);
          },
          release() {},
        };
      },
    };
    const pushes = [];
    const paymentClient = {
      async initiateStkPush(...args) {
        pushes.push(args);
        return { CheckoutRequestID: 'checkout-1' };
      },
    };

    assert.equal(
      await handleContribute('254700000001', database, paymentClient),
      'Check your phone for the M-Pesa prompt.'
    );
    assert.equal(calls[1].params[0], 'cycle-1');
    assert.equal(calls[1].params[1], 'member-1');
    assert.equal(calls[1].params[2], 200000);
    assert.deepEqual(pushes, [['+254700000001', 200000, 'contribution-1']]);
  });

  it('does not send another STK push when the unique contribution already exists', async () => {
    const database = {
      async query(sql) {
        if (sql.includes('FROM members m')) {
          return {
            rows: [{
              member_id: 'member-1',
              chama_id: 'chama-1',
              contribution_amount_cents: 200000,
              cycle_id: 'cycle-1',
            }],
          };
        }
        if (sql.startsWith('INSERT INTO contributions')) return { rows: [] };
        throw new Error(`Unexpected query: ${sql}`);
      },
    };
    const paymentClient = {
      async initiateStkPush() {
        throw new Error('STK push should not be called for a duplicate.');
      },
    };

    assert.equal(
      await handleContribute('254700000001', database, paymentClient),
      'You already have a pending contribution this cycle.'
    );
  });

  it('marks a contribution paid when its callback arrived before the STK response', async () => {
    const sentMessages = [];
    const database = {
      async query(sql) {
        if (sql.includes('FROM members m')) {
          return {
            rows: [{
              member_id: 'member-1',
              chama_id: 'chama-1',
              contribution_amount_cents: 200000,
              cycle_id: 'cycle-1',
            }],
          };
        }
        if (sql.startsWith('INSERT INTO contributions')) {
          return { rows: [{ id: 'contribution-1' }] };
        }
        throw new Error(`Unexpected query: ${sql}`);
      },
      async connect() {
        return {
          async query(sql) {
            if (sql === 'BEGIN' || sql === 'COMMIT') return { rowCount: null, rows: [] };
            if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
            if (sql.includes('SET mpesa_checkout_request_id')) {
              return { rowCount: 1, rows: [{ id: 'contribution-1' }] };
            }
            if (sql.includes('FROM mpesa_callback_inbox')) {
              return { rows: [{ mpesa_reference: 'receipt-1' }] };
            }
            if (sql.includes("SET status = 'paid'")) {
              return { rows: [{ member_id: 'member-1' }] };
            }
            if (sql.includes('SELECT phone FROM members')) {
              return { rows: [{ phone: '+254700000001' }] };
            }
            if (sql.startsWith('DELETE FROM mpesa_callback_inbox')) {
              return { rowCount: 1, rows: [] };
            }
            throw new Error(`Unexpected transaction query: ${sql}`);
          },
          release() {},
        };
      },
    };

    const reply = await handleContribute(
      '254700000001',
      database,
      { async initiateStkPush() { return { CheckoutRequestID: 'checkout-1' }; } },
      async (...args) => sentMessages.push(args)
    );

    assert.equal(reply, 'Check your phone for the M-Pesa prompt.');
    assert.deepEqual(sentMessages, [
      ['+254700000001', 'Contribution received. Thank you.'],
    ]);
  });
});
