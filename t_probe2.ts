// Minimal fake Postgres that answers the handshake and dumps the Parse packet,
// so we can see exactly what SQL text Bun compiles a nested sql`` fragment into.
const server = Bun.listen({
  hostname: "127.0.0.1",
  port: 54329,
  socket: {
    data(socket, data) {
      const buf = Buffer.from(data);
      // SSLRequest
      if (buf.length === 8 && buf.readInt32BE(4) === 80877103) {
        socket.write(Buffer.from("N"));
        return;
      }
      if (buf.readInt32BE(4) === 196608) {
        // AuthenticationOk
        const r = Buffer.alloc(9);
        r.write("R", 0, "latin1");
        r.writeInt32BE(8, 1);
        r.writeInt32BE(0, 5);
        // ReadyForQuery
        const z = Buffer.alloc(6);
        z.write("Z", 0, "latin1");
        z.writeInt32BE(5, 1);
        z.write("I", 5, "latin1");
        socket.write(Buffer.concat([r, z]));
        return;
      }
      // dump anything else, printing printable ascii
      console.log("---- packet ----");
      console.log(JSON.stringify(buf.toString("latin1")));
      process.exit(0);
    },
  },
});

const { SQL } = await import("bun");
const sql = new SQL({ url: "postgresql://u:p@127.0.0.1:54329/db", max: 1, tls: false });
const active: boolean | undefined = undefined;
try {
  await sql`UPDATE agents SET name = ${"n"}, active = ${active ?? sql`active`} WHERE id = ${"i"}`;
} catch (e) {
  console.log("err:", String(e));
}
server.stop();
