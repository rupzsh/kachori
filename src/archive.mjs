const CRC = Uint32Array.from({length:256}, (_,index) => {
  let value=index;
  for (let bit=0;bit<8;bit++) value=(value>>>1)^((value&1)?0xedb88320:0);
  return value>>>0;
});

function crc32(data) {
  let crc=0xffffffff;
  for (const byte of data) crc=(crc>>>8)^CRC[(crc^byte)&0xff];
  return (crc^0xffffffff)>>>0;
}

const reserved=/^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i;
function safePath(path) {
  return typeof path==='string' && path.length<=240 && path.split('/').every(part =>
    part.length<=100 && /^(?!\.{1,2}$)[A-Za-z0-9_.-]+$/.test(part) &&
    !part.endsWith('.') && !reserved.test(part));
}

export function bundleFilename(name,version) {
  const safe = name.replace(/^@/,'').replace(/[^A-Za-z0-9_.-]+/g,'-').replace(/^[.-]+|[.-]+$/g,'').slice(0,100);
  const ver = version.replace(/[^A-Za-z0-9_.-]+/g,'-').replace(/^[.-]+|[.-]+$/g,'');
  return (safe || 'sdk') + (ver ? '-' + ver : '') + '.zip';
}

export function storedZip(files,{limit=8*1024*1024}={}) {
  const entries=Object.entries(files);
  if (entries.length>1024 || !Number.isSafeInteger(limit) || limit<22 || limit>0xffffffff) throw new Error('Archive exceeds the size limit');
  entries.sort(([a],[b])=>a<b?-1:a>b?1:0);
  const seen=new Set();
  const content=[];
  const central=[];
  let offset=0, centralBytes=0;
  for (const [path,body] of entries) {
    if (!safePath(path) || typeof body!=='string' || seen.has(path.toLowerCase())) throw new Error('Unsafe archive path');
    seen.add(path.toLowerCase());
    const pathBytes=Buffer.from(path);
    const length=Buffer.byteLength(body);
    if (offset+centralBytes+30+46+pathBytes.length*2+length+22>limit) throw new Error('Archive exceeds the size limit');
    const data=Buffer.from(body);
    const crc=crc32(data);
    const local=Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50,0);
    local.writeUInt16LE(20,4);
    local.writeUInt16LE(0x0800,6); // UTF-8, no descriptor or compression.
    local.writeUInt16LE(33,12); // deterministic 1980-01-01.
    local.writeUInt32LE(crc,14);
    local.writeUInt32LE(length,18);
    local.writeUInt32LE(length,22);
    local.writeUInt16LE(pathBytes.length,26);
    content.push(local,pathBytes,data);

    const directory=Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50,0);
    directory.writeUInt16LE(20,4);
    directory.writeUInt16LE(20,6);
    directory.writeUInt16LE(0x0800,8);
    directory.writeUInt16LE(33,14);
    directory.writeUInt32LE(crc,16);
    directory.writeUInt32LE(length,20);
    directory.writeUInt32LE(length,24);
    directory.writeUInt16LE(pathBytes.length,28);
    directory.writeUInt32LE(offset,42);
    central.push(directory,pathBytes);
    centralBytes+=46+pathBytes.length;
    offset+=30+pathBytes.length+length;
  }
  const end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0);
  end.writeUInt16LE(entries.length,8);
  end.writeUInt16LE(entries.length,10);
  end.writeUInt32LE(centralBytes,12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...content,...central,end],offset+centralBytes+22);
}
