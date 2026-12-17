# Wire contract v1

Desktop 1.2 adds a reserved signal value, peerjs. This uses the public PeerServer over WSS, with the guest initiating a standard data-channel offer. The host checks the offer proof and returns a WebRTC answer. The guest verifies the signed room identity and answer over the newly created data channel before joining. Only signaling metadata goes to PeerServer. A blank signal still selects LAN and a wss:// URL selects the self-hosted service.

JSON text over ws://127.0.0.1:8765 or wss://domain (root by default). One connection per member or bridge. Client sends one initial message:

- {type:"create",name,target,switchVotes} (target string, default "". Optional switchVotes defaults to 0.)
- {type:"join",room,name}
- {type:"resume",room,token}
- extension only {type:"pair",code} (host copies combined server URL + space + code)
- extension reconnect {type:"resumeBridge",room,token}

Server replies {type:"welcome",room,token,id} then full {type:"state",room,me,host,paused,locked,direct,defaultDirect,paired,pairCode,target,video,round,busy,members,up,down,need,myVote,good,bad,myRating,modes,proposals}. State is personalized and resent on updates. me,host are member id strings. pairCode HOST ONLY, rotated by {type:"pairCode"} which also revokes old pairing. paired true when bridge online. video string id or "" if unbound. round integer. members [{id,name,online,direct}]. up,down,need,good,bad ints. myVote "up"/"down"/"", myRating "good"/"bad"/"". modes {like:"auto",favorite:"auto",share:"auto",comment:"auto"} values auto/confirm/off. proposals array [{action,text,count,mine,status}] status voting/pending/busy/done; pending means host confirmation. text = comment, or exact target for share. One proposal per action per round.

Server errors {type:"error",message,fatal} fatal true for handshake failure, notifications {type:"notice",message}. Client may send {type:"ping"} receives {type:"pong"}. Client sends:

- {type:"vote",round,direction:"up"|"down",switchVotes} toggle, up=previous, down=next. Optional switchVotes echoes the room setting to reject votes sent under a different rule. {type:"direct",round,direction}
- {type:"rate",round,rating:"good"|"bad"} set/change
- {type:"emoji",round,emoji} unicode
- {type:"action",round,action:"like"|"favorite"|"share",text} toggle vote, exact target required on share
- {type:"action",round,action:"comment",text,commentRevision,intent:"create"|"vote"|"withdraw"|"edit"} with exact text for a vote or withdrawal
- {type:"decide",round,action,accept:boolean,text,commentRevision} host confirm/reject. Include commentRevision for comments.
- {type:"set",key,value} host keys paused/locked/direct/defaultDirect boolean, target string, like/favorite/share/comment mode string.
- {type:"member",id,direct:boolean}, {type:"kick",id}, {type:"pairCode"} host
- {type:"leave"} intentional exit (host closes room). Connection loss permits resume.

State includes switchVotes, an integer from 0 to 20. Zero uses need (strict online majority including the host). A positive value sets a fixed threshold for each direction even when fewer people are online. Only the host can change it via {type:"set",key:"switchVotes",value}. Changes clear both direction tallies without triggering a switch or resetting ratings and action proposals. Action proposals always require need. Older servers omit switchVotes and support majority only.

Extension receives {type:"welcome",room,token,id:"bridge"} then sends {type:"video",video} on welcome and when changed, "" when unavailable. Server to extension {type:"emoji",emoji,video} or {type:"execute",id,video,action,text} action one of up/down/like/favorite/share/comment. text is exact comment or target. Extension replies {type:"result",id,ok:boolean,message} and sends video updates independently. On successful navigation server waits for actual changed video before allowing another switch (timeout with notice). Bridge does NOT receive room state or member info. Error/notice/ping/pong same as client.

Allow rating/voting only on a bound video. Do not create a fake live demo implicitly. Reject stale rounds and unprivileged commands. No persistent disk storage on server needed.

With recipient synchronization, the extension supplies syncTarget=true, expectedTarget (the clipboard snapshot) and target (the confirmed selection) with pair. A stale snapshot is rejected before consuming the code. The trusted room service includes target in the bridge welcome and resume responses. Only the host can set the room target with set. Only the paired extension can send setRecipient with expectedTarget and target. A change cancels pending shares before the service sends recipient to the bridge and distributes the new room state. The extension checks the exact current name on every share command. Legacy bridge sessions keep their original target until paired again.

Since 1.6, only a configured WSS server can negotiate a fallback. The guest advertises relay support in signal-join. The broker sends a random request ID and both peers exchange ephemeral X25519 public keys in their negotiation messages. The host signs its key together with its room, link ID and SDP. Use a trusted signaling server for key exchange. After an answered offer, the guest may present the same code and single-use relayId on a new socket. The broker sends relay-request to the registered host and accepts signal-bind with a fresh single-use ticket on a separate socket. After relay-ready, peers confirm possession of the derived keys with an encrypted greeting. HKDF-SHA256 derives two directional AES-256-GCM keys per link. Ordered binary frames use an implicit counter per direction and a 16-byte authentication tag. Voice, video and extension pairing stay outside this channel. Rejoining creates a fresh exchange. LAN and PeerJS do not offer relay.

State includes an opaque commentRevision even when there is no active proposal. Every comment request must echo the revision displayed to that user. Creating or editing a proposal changes the revision. The comment proposal includes author (member ID). Only that author has canEdit during voting or pending confirmation. Editing discards prior votes and counts just the author's new vote. Busy or completed comments are immutable. Legacy clients and room servers can still use other actions but must upgrade before participating in comments.

Extension also accepts {type:"cancel",id}. Host "decide" must include exact text for comments or shares. Proposals include canEdit. Pairing code is 10 digits, room is 8 digits. Both are strings. Join can include the guest's previous token to restore their identity, subject to the server accepting their session.

In P2P mode peer.js uses one WebRTC data channel per invited guest and forwards only guest operations to the local room. The desktop sends {type:"publish",room,signal,refresh} to the host subprocess once the local room is ready. It returns {type:"published",code} containing a reusable eight-digit code. A guest sends {type:"join",code,signal}. Empty signal selects multicast discovery, otherwise a WSS service exchanges signed offers and responses. Only a guest attempting to join starts a time-limited WebRTC negotiation. Its failure has no effect on other guests or the published code. Never use the eight-digit guest code for browser pairing. For a browser the desktop copies the server URL, a ten-digit one-time code and an optional exact recipient name, separated by spaces.
