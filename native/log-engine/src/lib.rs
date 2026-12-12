//! 索引不存储原文。每个块按完整行切分，三字节指纹只用于排除不可能命中的块。
//! 候选块始终回到原文件逐行匹配，避免哈希冲突带来错误结果。
use anyhow::{ensure, Context, Result};
use memchr::memmem::Finder;
use std::{
    fs::File,
    io::{BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write},
    path::Path,
    time::UNIX_EPOCH,
};
use tempfile::NamedTempFile;

const BLOCK: u64 = 128 * 1024;
const MAX_LINE: u64 = 8 * 1024 * 1024;
const FILTER: usize = 2048;
const RECORD: usize = 16 + FILTER;

fn stamp(path: &Path, file: &File) -> Result<Vec<u8>> {
    let meta = file.metadata()?;
    ensure!(meta.is_file(), "只支持普通日志文件");
    let mut header = b"SCXIDX01".to_vec();
    header
        .extend(crc32fast::hash(path.canonicalize()?.as_os_str().as_encoded_bytes()).to_le_bytes());
    header.extend(meta.len().to_le_bytes());
    header.extend(
        meta.modified()?
            .duration_since(UNIX_EPOCH)?
            .as_nanos()
            .to_le_bytes(),
    );
    Ok(header)
}

fn read_line(reader: &mut BufReader<File>, buf: &mut Vec<u8>) -> Result<u64> {
    buf.clear();
    let n = reader.take(MAX_LINE + 1).read_until(b'\n', buf)? as u64;
    ensure!(n <= MAX_LINE, "单行超过 8 MiB，请检查日志格式");
    Ok(n)
}

fn bit(triple: &[u8]) -> (usize, u8) {
    let key = u32::from_le_bytes([triple[0], triple[1], triple[2], 0]);
    let index = (key.wrapping_mul(0x9e3779b1) >> 18) as usize;
    (index / 8, 1 << (index % 8))
}

#[derive(Debug, PartialEq, Eq)]
pub struct IndexStats {
    pub bytes: u64,
    pub lines: u64,
}

/// 原子创建新索引，保留已有目标，避免覆盖用户文件。
pub fn build(path: &Path, dest: &Path) -> Result<IndexStats> {
    let mut reader = BufReader::new(File::open(path)?);
    let header = stamp(path, reader.get_ref())?;
    let size = reader.get_ref().metadata()?.len();
    let mut temp = NamedTempFile::new_in(dest.parent().unwrap_or(Path::new(".")))?;
    let mut line = Vec::new();
    let (mut offset, mut number) = (0u64, 1u64);
    {
        let mut writer = BufWriter::new(&mut temp);
        writer.write_all(&header)?;
        while offset < size {
            let mut record = [0u8; RECORD];
            let start = offset;
            while offset - start < BLOCK && offset < size {
                let n = read_line(&mut reader, &mut line)?;
                ensure!(n > 0, "索引期间日志被截断");
                for triple in line.windows(3) {
                    let (byte, mask) = bit(triple);
                    record[16 + byte] |= mask;
                }
                offset += n;
                number += 1;
            }
            // 块尾偏移和下一行号可直接定位下一块，无需读取被跳过的日志。
            record[..8].copy_from_slice(&offset.to_le_bytes());
            record[8..16].copy_from_slice(&number.to_le_bytes());
            writer.write_all(&record)?;
            writer.write_all(&crc32fast::hash(&record).to_le_bytes())?;
        }
        writer.flush()?;
    }
    ensure!(
        offset == size && stamp(path, &File::open(path)?)? == header,
        "索引期间日志发生变化"
    );
    temp.as_file().sync_all()?;
    temp.persist_noclobber(dest)
        .context("无法保存索引，请使用新的文件名")?;
    Ok(IndexStats {
        bytes: size,
        lines: number - 1,
    })
}

/// 命中逐行交给调用方，CLI 流式输出，桌面端只保留一页预览。
/// 命中位置为行内字节偏移，可用于超长行截取关键词附近的片段。
pub fn search(
    path: &Path,
    query: &str,
    index: Option<&Path>,
    from: u64,
    limit: u64,
    mut visit: impl FnMut(u64, u64, &[u8], usize) -> Result<()>,
) -> Result<()> {
    ensure!(
        !query.is_empty() && !query.contains('\n'),
        "关键词不能为空或含换行"
    );
    let mut reader = BufReader::new(File::open(path)?);
    let size = reader.get_ref().metadata()?.len();
    let mut idx = index.map(File::open).transpose()?.map(BufReader::new);
    let header = stamp(path, reader.get_ref())?;
    if let Some(file) = &mut idx {
        let mut actual = vec![0; header.len()];
        file.read_exact(&mut actual).context("索引头不完整")?;
        ensure!(actual == header, "索引已过期或文件不匹配，请重建索引");
    }
    let finder = Finder::new(query.as_bytes());
    let mut line = Vec::new();
    let (mut offset, mut number, mut hits) = (0u64, 1u64, 0u64);
    while offset < size && hits < limit {
        let mut end = size;
        if let Some(file) = &mut idx {
            let mut record = [0u8; RECORD];
            let mut checksum = [0u8; 4];
            file.read_exact(&mut record).context("索引记录不完整")?;
            file.read_exact(&mut checksum)?;
            ensure!(
                crc32fast::hash(&record).to_le_bytes() == checksum,
                "索引损坏"
            );
            end = u64::from_le_bytes(record[..8].try_into()?);
            let next = u64::from_le_bytes(record[8..16].try_into()?);
            ensure!(offset < end && end <= size && number < next, "索引偏移异常");
            // 只取前 64 个指纹，长关键词仍由原文确认。短于三字节时不做过滤。
            if next <= from
                || query.as_bytes().windows(3).take(64).any(|key| {
                    let (byte, mask) = bit(key);
                    record[16 + byte] & mask == 0
                })
            {
                offset = end;
                number = next;
                reader.seek(SeekFrom::Start(offset))?;
                continue;
            }
        }
        while offset < end && hits < limit {
            let n = read_line(&mut reader, &mut line)?;
            ensure!(n > 0 && offset + n <= end, "日志或索引的边界发生变化");
            if line.last() == Some(&b'\n') {
                line.pop();
                if line.last() == Some(&b'\r') {
                    line.pop();
                }
            }
            if number >= from {
                if let Some(position) = finder.find(&line) {
                    visit(number, offset, &line, position)?;
                    hits += 1;
                }
            }
            offset += n;
            number += 1;
        }
    }
    if idx.is_some() {
        ensure!(
            stamp(path, &File::open(path)?)? == header,
            "搜索期间日志发生变化"
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexed_and_plain_agree_across_blocks() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("中文.log");
        let index = dir.path().join("index");
        let text = format!("{}\r\n{}尾", "设备".repeat(25000), "normal\n".repeat(40000));
        std::fs::write(&path, text.as_bytes())?;
        assert_eq!(
            build(&path, &index)?,
            IndexStats {
                bytes: text.len() as u64,
                lines: 40002
            }
        );
        for query in ["设备", "尾", "normal", "a", "missing"] {
            for from in [1, 2, 30000, 40002] {
                let collect = |idx: Option<&Path>| -> Result<Vec<_>> {
                    let mut rows = Vec::new();
                    search(&path, query, idx, from, 3, |line, offset, bytes, pos| {
                        assert_eq!(
                            &text.as_bytes()[offset as usize..offset as usize + bytes.len()],
                            bytes
                        );
                        assert_eq!(&bytes[pos..pos + query.len()], query.as_bytes());
                        rows.push((line, offset, pos));
                        Ok(())
                    })?;
                    Ok(rows)
                };
                assert_eq!(collect(None)?, collect(Some(&index))?);
            }
        }
        Ok(())
    }

    #[test]
    fn detects_mutation_and_never_overwrites() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("original");
        let index = dir.path().join("index");
        std::fs::write(&path, b"a\nb\nc")?;
        build(&path, &index)?;
        assert!(build(&path, &path).is_err());
        assert_eq!(std::fs::read(&path)?, b"a\nb\nc");
        let result = search(&path, "a", Some(&index), 1, 1, |_, _, _, _| {
            std::fs::write(&path, b"changed")?;
            Ok(())
        });
        assert!(result.is_err());
        assert!(search(&path, "changed", Some(&index), 1, 1, |_, _, _, _| Ok(())).is_err());
        Ok(())
    }
}
