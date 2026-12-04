// scripts/e2e/fixtures/mediaFixtures.mjs
// Pure-JS synthetic media, HLS fMP4, subtitle (.vtt/.srt/.ass), and Miruro HTML fixtures.
// Zero external binaries (no ffmpeg) or npm packages required.

class BitWriter {
  constructor() {
    this.bytes = [];
    this.curByte = 0;
    this.bitCount = 0;
  }

  writeBit(bit) {
    this.curByte = (this.curByte << 1) | (bit ? 1 : 0);
    this.bitCount += 1;
    if (this.bitCount === 8) {
      this.bytes.push(this.curByte);
      this.curByte = 0;
      this.bitCount = 0;
    }
  }

  writeBits(val, n) {
    for (let i = n - 1; i >= 0; i -= 1) {
      this.writeBit((val >>> i) & 1);
    }
  }

  writeUE(val) {
    const codeNum = val >>> 0;
    const leadingZeros = codeNum === 0 ? 0 : Math.floor(Math.log2(codeNum + 1));
    for (let i = 0; i < leadingZeros; i += 1) this.writeBit(0);
    this.writeBits(codeNum + 1, leadingZeros + 1);
  }

  writeSE(val) {
    const mapped = val <= 0 ? (-val) * 2 : (val * 2 - 1);
    this.writeUE(mapped);
  }

  alignToByte() {
    if (this.bitCount > 0) {
      this.curByte <<= (8 - this.bitCount);
      this.bytes.push(this.curByte);
      this.curByte = 0;
      this.bitCount = 0;
    }
  }

  writeRbspTrailingBits() {
    this.writeBit(1);
    this.alignToByte();
  }

  writeByte(b) {
    this.alignToByte();
    this.bytes.push(b & 0xff);
  }

  toBuffer() {
    this.alignToByte();
    return Buffer.from(this.bytes);
  }
}

function escapeNalRbsp(rbsp) {
  const out = [];
  let zeros = 0;
  for (let i = 0; i < rbsp.length; i += 1) {
    const b = rbsp[i];
    if (zeros >= 2 && b <= 0x03) {
      out.push(0x03);
      zeros = 0;
    }
    out.push(b);
    zeros = b === 0x00 ? zeros + 1 : 0;
  }
  return Buffer.from(out);
}

function buildSpsNal(width, height) {
  const mbsW = Math.ceil(width / 16);
  const mbsH = Math.ceil(height / 16);
  const bw = new BitWriter();
  bw.writeBits(0x67, 8); // forbidden=0, nal_ref_idc=3, type=7 (SPS)
  bw.writeBits(66, 8);   // Baseline profile_idc
  bw.writeBits(0x80, 8); // constraint_set0_flag=1
  bw.writeBits(30, 8);   // level 3.0
  bw.writeUE(0);         // seq_parameter_set_id
  bw.writeUE(0);         // log2_max_frame_num_minus4
  bw.writeUE(2);         // pic_order_cnt_type = 2
  bw.writeUE(0);         // max_num_ref_frames = 0
  bw.writeBit(0);        // gaps_in_frame_num_value_allowed_flag
  bw.writeUE(mbsW - 1);
  bw.writeUE(mbsH - 1);
  bw.writeBit(1);        // frame_mbs_only_flag
  bw.writeBit(0);        // direct_8x8_inference_flag
  bw.writeBit(0);        // frame_cropping_flag
  bw.writeBit(0);        // vui_parameters_present_flag
  bw.writeRbspTrailingBits();
  const buf = bw.toBuffer();
  return Buffer.concat([Buffer.from([buf[0]]), escapeNalRbsp(buf.subarray(1))]);
}

function buildPpsNal() {
  const bw = new BitWriter();
  bw.writeBits(0x68, 8); // nal_ref_idc=3, type=8 (PPS)
  bw.writeUE(0);         // pic_parameter_set_id
  bw.writeUE(0);         // seq_parameter_set_id
  bw.writeBit(0);        // entropy_coding_mode_flag (CAVLC)
  bw.writeBit(0);        // bottom_field_pic_order_in_frame_present_flag
  bw.writeUE(0);         // num_slice_groups_minus1
  bw.writeUE(0);         // num_ref_idx_l0_default_active_minus1
  bw.writeUE(0);         // num_ref_idx_l1_default_active_minus1
  bw.writeBit(0);        // weighted_pred_flag
  bw.writeBits(0, 2);    // weighted_bipred_idc
  bw.writeSE(0);         // pic_init_qp_minus26
  bw.writeSE(0);         // pic_init_qs_minus26
  bw.writeSE(0);         // chroma_qp_index_offset
  bw.writeBit(0);        // deblocking_filter_control_present_flag
  bw.writeBit(0);        // constrained_intra_pred_flag
  bw.writeBit(0);        // redundant_pic_cnt_present_flag
  bw.writeRbspTrailingBits();
  const buf = bw.toBuffer();
  return Buffer.concat([Buffer.from([buf[0]]), escapeNalRbsp(buf.subarray(1))]);
}

function buildIdrIpcmNal(width, height, frameIdx) {
  const mbsW = Math.ceil(width / 16);
  const mbsH = Math.ceil(height / 16);
  const mbCount = mbsW * mbsH;
  const bw = new BitWriter();
  bw.writeBits(0x65, 8); // nal_ref_idc=3, type=5 (IDR)
  bw.writeUE(0);         // first_mb_in_slice
  bw.writeUE(7);         // slice_type = 7 (I slice)
  bw.writeUE(0);         // pic_parameter_set_id
  bw.writeBits(0, 4);    // frame_num (4 bits)
  bw.writeUE(frameIdx);  // idr_pic_id
  bw.writeBit(0);        // no_output_of_prior_pics_flag
  bw.writeBit(0);        // long_term_reference_flag
  bw.writeSE(0);         // slice_qp_delta

  // Keep luma/chroma inside [20..235] so 0x000000..0x000003 never appears in pixels.
  const yVal = 24 + ((frameIdx * 11) % 200);
  const uVal = 80 + ((frameIdx * 7) % 100);
  const vVal = 160 - ((frameIdx * 5) % 90);

  for (let mb = 0; mb < mbCount; mb += 1) {
    bw.writeUE(25);      // mb_type = I_PCM
    bw.alignToByte();    // pcm_alignment_zero_bit
    const yMb = Math.min(235, Math.max(20, yVal + ((mb * 9) % 24)));
    for (let i = 0; i < 256; i += 1) bw.bytes.push(yMb);
    for (let i = 0; i < 64; i += 1) bw.bytes.push(uVal);
    for (let i = 0; i < 64; i += 1) bw.bytes.push(vVal);
  }
  bw.writeRbspTrailingBits();
  return bw.toBuffer();
}

function u32be(n) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
}

function u16be(n) {
  const b = Buffer.allocUnsafe(2);
  b.writeUInt16BE(n & 0xffff, 0);
  return b;
}

function u64be(n) {
  const b = Buffer.allocUnsafe(8);
  b.writeBigUInt64BE(BigInt(n), 0);
  return b;
}

function box(type, ...parts) {
  const payload = Buffer.concat(parts);
  const hdr = Buffer.allocUnsafe(8);
  hdr.writeUInt32BE(8 + payload.length, 0);
  hdr.write(type, 4, 4, 'ascii');
  return Buffer.concat([hdr, payload]);
}

function fullBox(type, version, flags, ...parts) {
  const vf = Buffer.allocUnsafe(4);
  vf[0] = version & 0xff;
  vf[1] = (flags >>> 16) & 0xff;
  vf[2] = (flags >>> 8) & 0xff;
  vf[3] = flags & 0xff;
  return box(type, vf, ...parts);
}

function buildAvcC(sps, pps) {
  return box(
    'avcC',
    Buffer.from([
      1,      // configurationVersion
      sps[1], // AVCProfileIndication
      sps[2], // profile_compatibility
      sps[3], // AVCLevelIndication
      0xff,   // lengthSizeMinusOne = 3 (4-byte NAL length)
      0xe1    // numOfSequenceParameterSets = 1
    ]),
    u16be(sps.length),
    sps,
    Buffer.from([1]), // numOfPictureParameterSets = 1
    u16be(pps.length),
    pps
  );
}

function buildAvc1Box(width, height, avccBox) {
  const pre = Buffer.alloc(78, 0);
  pre.writeUInt16BE(1, 6);        // data_reference_index = 1
  pre.writeUInt16BE(width, 24);
  pre.writeUInt16BE(height, 26);
  pre.writeUInt32BE(0x00480000, 28); // horizresolution 72 dpi
  pre.writeUInt32BE(0x00480000, 32); // vertresolution 72 dpi
  pre.writeUInt16BE(1, 40);          // frame_count = 1
  pre.writeUInt16BE(0x0018, 74);     // depth = 24
  pre.writeInt16BE(-1, 76);          // pre_defined = -1
  return box('avc1', pre, avccBox);
}

const IDENTITY_MATRIX = Buffer.from([
  0x00, 0x01, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0x00, 0x01, 0x00, 0x00, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0x40, 0x00, 0x00, 0x00
]);

export function buildSyntheticMp4({ width = 32, height = 32, fps = 15, frames = 60 } = {}) {
  const timescale = 90000;
  const sampleDuration = Math.round(timescale / fps);
  const totalDuration = sampleDuration * frames;
  const sps = buildSpsNal(width, height);
  const pps = buildPpsNal();

  const avccFrames = [];
  for (let i = 0; i < frames; i += 1) {
    const idr = buildIdrIpcmNal(width, height, i);
    avccFrames.push(Buffer.concat([u32be(idr.length), idr]));
  }

  const mdatPayload = Buffer.concat(avccFrames);
  const mdatBox = box('mdat', mdatPayload);

  const ftypBox = box(
    'ftyp',
    Buffer.from('isom', 'ascii'),
    u32be(0x200),
    Buffer.from('isomiso2avc1mp41', 'ascii')
  );

  const mvhd = fullBox(
    'mvhd', 0, 0,
    u32be(0), u32be(0), u32be(timescale), u32be(totalDuration),
    u32be(0x00010000), u16be(0x0100), Buffer.alloc(10, 0),
    IDENTITY_MATRIX,
    Buffer.alloc(24, 0),
    u32be(2)
  );

  const tkhd = fullBox(
    'tkhd', 0, 3,
    u32be(0), u32be(0), u32be(1), u32be(0), u32be(totalDuration),
    Buffer.alloc(8, 0),
    u16be(0), u16be(0), u16be(0), u16be(0),
    IDENTITY_MATRIX,
    u32be(width << 16),
    u32be(height << 16)
  );

  const mdhd = fullBox(
    'mdhd', 0, 0,
    u32be(0), u32be(0), u32be(timescale), u32be(totalDuration),
    u16be(0x55c4), u16be(0)
  );

  const hdlr = fullBox(
    'hdlr', 0, 0,
    u32be(0),
    Buffer.from('vide', 'ascii'),
    Buffer.alloc(12, 0),
    Buffer.from('VideoHandler\0', 'ascii')
  );

  const vmhd = fullBox('vmhd', 0, 1, u16be(0), u16be(0), u16be(0), u16be(0));
  const urlBox = fullBox('url ', 0, 1);
  const dref = fullBox('dref', 0, 0, u32be(1), urlBox);
  const dinf = box('dinf', dref);

  const avcc = buildAvcC(sps, pps);
  const avc1 = buildAvc1Box(width, height, avcc);
  const stsd = fullBox('stsd', 0, 0, u32be(1), avc1);
  const stts = fullBox('stts', 0, 0, u32be(1), u32be(frames), u32be(sampleDuration));
  const stsc = fullBox('stsc', 0, 0, u32be(1), u32be(1), u32be(frames), u32be(1));
  const stsz = fullBox('stsz', 0, 0, u32be(0), u32be(frames), ...avccFrames.map(f => u32be(f.length)));
  const stss = fullBox('stss', 0, 0, u32be(frames), ...Array.from({ length: frames }, (_, i) => u32be(i + 1)));

  const buildMoov = (chunkOffset) => {
    const stco = fullBox('stco', 0, 0, u32be(1), u32be(chunkOffset));
    const stbl = box('stbl', stsd, stts, stsc, stsz, stss, stco);
    const minf = box('minf', vmhd, dinf, stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    const trak = box('trak', tkhd, mdia);
    return box('moov', mvhd, trak);
  };

  const dummyMoov = buildMoov(0);
  const mdatDataOffset = ftypBox.length + dummyMoov.length + 8;
  const moovBox = buildMoov(mdatDataOffset);
  return Buffer.concat([ftypBox, moovBox, mdatBox]);
}

export function buildFmp4HlsFixture({
  width = 32,
  height = 32,
  fps = 15,
  segmentCount = 3,
  framesPerSegment = 20
} = {}) {
  const timescale = 90000;
  const sampleDuration = Math.round(timescale / fps);
  const sps = buildSpsNal(width, height);
  const pps = buildPpsNal();

  const ftypBox = box(
    'ftyp',
    Buffer.from('isom', 'ascii'),
    u32be(0x200),
    Buffer.from('isomiso6avc1mp41', 'ascii')
  );

  const mvhd = fullBox(
    'mvhd', 0, 0,
    u32be(0), u32be(0), u32be(timescale), u32be(0),
    u32be(0x00010000), u16be(0x0100), Buffer.alloc(10, 0),
    IDENTITY_MATRIX,
    Buffer.alloc(24, 0),
    u32be(2)
  );

  const tkhd = fullBox(
    'tkhd', 0, 3,
    u32be(0), u32be(0), u32be(1), u32be(0), u32be(0),
    Buffer.alloc(8, 0),
    u16be(0), u16be(0), u16be(0), u16be(0),
    IDENTITY_MATRIX,
    u32be(width << 16),
    u32be(height << 16)
  );

  const mdhd = fullBox(
    'mdhd', 0, 0,
    u32be(0), u32be(0), u32be(timescale), u32be(0),
    u16be(0x55c4), u16be(0)
  );

  const hdlr = fullBox(
    'hdlr', 0, 0,
    u32be(0),
    Buffer.from('vide', 'ascii'),
    Buffer.alloc(12, 0),
    Buffer.from('VideoHandler\0', 'ascii')
  );

  const vmhd = fullBox('vmhd', 0, 1, u16be(0), u16be(0), u16be(0), u16be(0));
  const urlBox = fullBox('url ', 0, 1);
  const dref = fullBox('dref', 0, 0, u32be(1), urlBox);
  const dinf = box('dinf', dref);

  const avc1 = buildAvc1Box(width, height, buildAvcC(sps, pps));
  const stsd = fullBox('stsd', 0, 0, u32be(1), avc1);
  const emptyCount = u32be(0);
  const stbl = box(
    'stbl',
    stsd,
    fullBox('stts', 0, 0, emptyCount),
    fullBox('stsc', 0, 0, emptyCount),
    fullBox('stsz', 0, 0, u32be(0), emptyCount),
    fullBox('stco', 0, 0, emptyCount)
  );
  const minf = box('minf', vmhd, dinf, stbl);
  const mdia = box('mdia', mdhd, hdlr, minf);
  const trak = box('trak', tkhd, mdia);

  const trex = fullBox(
    'trex', 0, 0,
    u32be(1),              // track_ID
    u32be(1),              // default_sample_description_index
    u32be(sampleDuration), // default_sample_duration
    u32be(0),              // default_sample_size
    u32be(0x02000000)      // default_sample_flags (sync sample)
  );
  const mvex = box('mvex', trex);
  const moov = box('moov', mvhd, trak, mvex);
  const initSegment = Buffer.concat([ftypBox, moov]);

  const segments = [];
  for (let segIdx = 0; segIdx < segmentCount; segIdx += 1) {
    const segFrames = [];
    for (let f = 0; f < framesPerSegment; f += 1) {
      const globalIdx = segIdx * framesPerSegment + f;
      const idr = buildIdrIpcmNal(width, height, globalIdx);
      segFrames.push(Buffer.concat([u32be(idr.length), idr]));
    }
    const mdatPayload = Buffer.concat(segFrames);
    const mdatBox = box('mdat', mdatPayload);

    const baseDecodeTime = BigInt(segIdx * framesPerSegment * sampleDuration);
    const mfhd = fullBox('mfhd', 0, 0, u32be(segIdx + 1));
    const tfhd = fullBox('tfhd', 0, 0x020000, u32be(1)); // default-base-is-moof
    const tfdt = fullBox('tfdt', 1, 0, u64be(baseDecodeTime));

    const trunEntries = segFrames.map(frame => Buffer.concat([
      u32be(sampleDuration),
      u32be(frame.length),
      u32be(0x02000000) // sample_is_non_sync_sample = 0, depends_on = 2 (I-frame)
    ]));

    const buildMoof = (dataOffset) => {
      const trun = fullBox(
        'trun', 0, 0x000701, // data-offset + sample-duration + sample-size + sample-flags
        u32be(segFrames.length),
        u32be(dataOffset),
        ...trunEntries
      );
      const traf = box('traf', tfhd, tfdt, trun);
      return box('moof', mfhd, traf);
    };

    const dummyMoof = buildMoof(0);
    const moof = buildMoof(dummyMoof.length + 8);
    const styp = box('styp', Buffer.from('msdh', 'ascii'), u32be(0), Buffer.from('msdhmsix', 'ascii'));
    segments.push(Buffer.concat([styp, moof, mdatBox]));
  }

  const segDurationSec = (framesPerSegment / fps).toFixed(3);
  const mediaPlaylistLines = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    `#EXT-X-TARGETDURATION:${Math.ceil(framesPerSegment / fps)}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-MAP:URI="init.mp4"'
  ];
  for (let i = 0; i < segmentCount; i += 1) {
    mediaPlaylistLines.push(`#EXTINF:${segDurationSec},`);
    mediaPlaylistLines.push(`seg${i}.m4s`);
  }
  mediaPlaylistLines.push('#EXT-X-ENDLIST');
  const mediaPlaylist = `${mediaPlaylistLines.join('\n')}\n`;

  const masterPlaylist = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=640x360,CODECS="avc1.42e01e"',
    '720p.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720,CODECS="avc1.42e01e"',
    '1080p.m3u8',
    ''
  ].join('\n');

  const singleVariantMasterPlaylist = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=640x360,CODECS="avc1.42e01e"',
    '720p.m3u8',
    ''
  ].join('\n');

  const embeddedSubsMasterPlaylist = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English Embedded",DEFAULT=YES,AUTOSELECT=YES,LANGUAGE="en",URI="subs.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="繁體中文 Embedded",DEFAULT=NO,AUTOSELECT=NO,LANGUAGE="zh-TW",URI="subs-tw.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=1800000,RESOLUTION=640x360,CODECS="avc1.42e01e",SUBTITLES="subs"',
    '720p.m3u8',
    ''
  ].join('\n');

  const subsPlaylistEn = [
    '#EXTM3U',
    '#EXT-X-TARGETDURATION:5',
    '#EXT-X-VERSION:3',
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXTINF:4.000,',
    'embedded-en.vtt',
    '#EXT-X-ENDLIST',
    ''
  ].join('\n');

  const subsPlaylistTw = [
    '#EXTM3U',
    '#EXT-X-TARGETDURATION:5',
    '#EXT-X-VERSION:3',
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXTINF:4.000,',
    'embedded-tw.vtt',
    '#EXT-X-ENDLIST',
    ''
  ].join('\n');

  return {
    initSegment,
    segments,
    mediaPlaylist,
    masterPlaylist,
    singleVariantMasterPlaylist,
    embeddedSubsMasterPlaylist,
    subsPlaylistEn,
    subsPlaylistTw
  };
}

export const SUBTITLE_FIXTURES = {
  enVtt: [
    'WEBVTT',
    '',
    '00:00:00.000 --> 00:00:02.000',
    'Hello from AniFlix E2E English Track',
    '',
    '00:00:02.000 --> 00:00:04.000',
    'Second cue at 2s mark',
    ''
  ].join('\n'),

  twVtt: [
    'WEBVTT',
    '',
    '00:00:00.000 --> 00:00:02.000',
    '繁體中文測試字幕第一行',
    '',
    '00:00:02.000 --> 00:00:04.000',
    '繁體中文第二段字幕內容',
    ''
  ].join('\n'),

  cnVtt: [
    'WEBVTT',
    '',
    '00:00:00.000 --> 00:00:04.000',
    '简体中文测试字幕内容转换',
    ''
  ].join('\n'),

  overlapVtt: [
    'WEBVTT',
    '',
    '00:00:00.000 --> 00:00:03.800',
    '[Sign: Episode Title Card]',
    '',
    '00:00:00.200 --> 00:00:03.500',
    'Dialogue: Simultaneous overlapping line!',
    ''
  ].join('\n'),

  delayedVtt: [
    'WEBVTT',
    '',
    '00:00:00.000 --> 00:00:04.000',
    'Delayed Slow VTT Cue Rendered Successfully',
    ''
  ].join('\n'),

  sampleSrt: [
    '1',
    '00:00:00,000 --> 00:00:02,000',
    '<i>SRT Converted Cue One</i>',
    '',
    '2',
    '00:00:02,000 --> 00:00:04,000',
    'SRT Converted Cue Two',
    ''
  ].join('\n'),

  sampleAss: [
    '[Script Info]',
    'Title: AniFlix E2E ASS Test',
    'ScriptType: v4.00+',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,2,2,10,10,10,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:00.00,0:00:02.50,Default,,0,0,0,,{\\pos(320,240)\\fad(100,100)}ASS Clean Dialogue Line\\NSecond ASS Line',
    'Dialogue: 0,0:00:00.50,0:00:03.50,Default,,0,0,0,,ASS Simultaneous Sign Text',
    ''
  ].join('\n')
};

export function buildMiruroHtmlFixtures(baseUrl) {
  const escapedM3u8 = `${baseUrl}/media/hls/master.m3u8`.replace(/\//g, '\\/');
  const escapedEnVtt = `${baseUrl}/subs/en.vtt`.replace(/\//g, '\\/');
  const escapedTwVtt = `${baseUrl}/subs/zh-tw.vtt`.replace(/\//g, '\\/');

  const watchStandardHtml = `<!doctype html><html><body><script>
    const payload = {tracks:[{track:"ssub",providers:[{server:"kiwi",Referer:"https://miruro.to/",streams:[{url:"${escapedM3u8}",format:"hls",quality:"1080p"}],subtitles:[{language:"English",file:"${escapedEnVtt}",default:true},{label:"Traditional Chinese",file:"${escapedTwVtt}"}]}]}],config:{}};
  </script></body></html>`;

  const watchFileFirstHtml = `<!doctype html><html><body><script>
    const payload = {tracks:[{track:"ssub",providers:[{server:"kiwi",Referer:"https://miruro.to/",streams:[{url:"${escapedM3u8}",format:"hls",quality:"720p"}],subtitles:[{file:"${escapedEnVtt}",kind:"captions",language:"English"},{file:"${escapedTwVtt}",label:"繁體中文"}]}]}],config:{}};
  </script></body></html>`;

  return { watchStandardHtml, watchFileFirstHtml };
}

export const EMBED_HTML_FIXTURE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Mock Embed Player</title></head>
<body style="margin:0;background:#111;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh;font-family:sans-serif">
  <div id="mock-embed-player">Mock Embed Player Active</div>
</body>
</html>`;

// Tiny valid 1x1 dark PNG (for poster/image proxy tests if needed)
export const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
