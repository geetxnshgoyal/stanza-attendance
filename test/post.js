import net from 'node:net';

// A pretend mail server on this computer. It keeps what it gets and refuses what it is told to.
export async function post({ password = 'secret', refuse = [] } = {}) {
  const mails = [], seen = [], state = { password, refuse };
  const server = net.createServer((s) => {
    let mail = null, text = '', data = false; const say = (l) => s.write(`${l}\r\n`);
    s.on('error', () => {}); say('220 pretend');
    s.on('data', (part) => {
      text += part;
      for (let end; (end = text.indexOf(data ? '\r\n.\r\n' : '\r\n')) >= 0;) {
        const line = text.slice(0, end); text = text.slice(end + (data ? 5 : 2));
        if (data) { data = false; mails.push({ ...mail, text: line.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) }); say('250 ok'); continue; }
        seen.push(line);
        if (/^EHLO/i.test(line)) say('250-pretend\r\n250 AUTH PLAIN');
        else if (/^AUTH PLAIN/i.test(line)) say(Buffer.from(line.slice(11), 'base64').toString().split('\0')[2] === state.password ? '235 ok' : '535 5.7.8 not accepted');
        else if (/^MAIL FROM/i.test(line)) { mail = { from: /<(.*)>/.exec(line)[1], to: [] }; say('250 ok'); }
        else if (/^RCPT TO/i.test(line)) { const to = /<(.*)>/.exec(line)[1]; if (state.refuse.includes(to)) say('550 5.1.1 no such user'); else { mail.to.push(to); say('250 ok'); } }
        else if (/^DATA/i.test(line)) { data = true; say('354 go'); } else if (/^QUIT/i.test(line)) { say('221 bye'); s.end(); } else say(/^STARTTLS/i.test(line) ? '502 no encryption here' : '250 ok');
      }
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { mails, seen, state, port: server.address().port, close: () => server.close(), to: () => mails.flatMap((m) => m.to).sort() };
}
