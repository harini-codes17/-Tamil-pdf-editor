import base64
import difflib
import io
from typing import Optional
from PIL import Image, ImageChops
from .pdf_core import open_pdf_checked


def compare_pdfs(
    old_bytes: bytes,
    new_bytes: bytes,
    old_password: Optional[str] = None,
    new_password: Optional[str] = None,
    max_pages: int = 50,
    dpi: int = 96,
) -> dict:
    """
    Compare two PDFs page by page: returns aligned page pairs, token-level text diffs,
    visual diff overlay image (base64 JPEG), side-by-side thumbnails, and summary counts.
    """
    old_doc = open_pdf_checked(old_bytes, old_password)
    new_doc = open_pdf_checked(new_bytes, new_password)
    try:
        n_old = min(old_doc.page_count, max_pages)
        n_new = min(new_doc.page_count, max_pages)
        total_pairs = max(n_old, n_new)
        results = []
        total_added = 0
        total_deleted = 0
        total_modified = 0
        identical_pages = 0

        for i in range(total_pairs):
            has_old = i < n_old
            has_new = i < n_new
            old_txt = old_doc[i].get_text("text") if has_old else ""
            new_txt = new_doc[i].get_text("text") if has_new else ""

            old_words = old_txt.split()
            new_words = new_txt.split()

            sm = difflib.SequenceMatcher(a=old_words, b=new_words)
            ops = []
            p_added = 0
            p_deleted = 0
            p_replaced = 0
            for tag, i1, i2, j1, j2 in sm.get_opcodes():
                if tag == "equal":
                    continue
                old_seg = " ".join(old_words[i1:i2])
                new_seg = " ".join(new_words[j1:j2])
                if tag == "insert":
                    p_added += (j2 - j1)
                elif tag == "delete":
                    p_deleted += (i2 - i1)
                elif tag == "replace":
                    p_replaced += max(i2 - i1, j2 - j1)
                ops.append({"type": tag, "old": old_seg[:220], "new": new_seg[:220]})

            old_b64 = None
            new_b64 = None
            diff_b64 = None
            visual_diff_pct = 0.0

            old_im = None
            new_im = None
            if has_old:
                opix = old_doc[i].get_pixmap(dpi=dpi, alpha=False)
                old_im = Image.frombytes("RGB", [opix.width, opix.height], opix.samples)
                obuf = io.BytesIO()
                old_im.save(obuf, format="JPEG", quality=75)
                old_b64 = "data:image/jpeg;base64," + base64.b64encode(obuf.getvalue()).decode("ascii")
            if has_new:
                npix = new_doc[i].get_pixmap(dpi=dpi, alpha=False)
                new_im = Image.frombytes("RGB", [npix.width, npix.height], npix.samples)
                nbuf = io.BytesIO()
                new_im.save(nbuf, format="JPEG", quality=75)
                new_b64 = "data:image/jpeg;base64," + base64.b64encode(nbuf.getvalue()).decode("ascii")

            if old_im is not None and new_im is not None:
                w = max(old_im.width, new_im.width)
                h = max(old_im.height, new_im.height)
                ca = Image.new("RGB", (w, h), (255, 255, 255))
                ca.paste(old_im, (0, 0))
                cb = Image.new("RGB", (w, h), (255, 255, 255))
                cb.paste(new_im, (0, 0))
                diff = ImageChops.difference(ca, cb).convert("L")
                mask = diff.point(lambda x: 255 if x > 18 else 0)
                hist = mask.histogram()
                changed_px = hist[255] if len(hist) > 255 else 0
                visual_diff_pct = round((changed_px / max(1, w * h)) * 100, 2)

                base = cb.convert("RGBA")
                overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
                red = Image.new("RGBA", (w, h), (239, 68, 68, 120))
                overlay.paste(red, (0, 0), mask)
                comp = Image.alpha_composite(base, overlay).convert("RGB")
                dbuf = io.BytesIO()
                comp.save(dbuf, format="JPEG", quality=75)
                diff_b64 = "data:image/jpeg;base64," + base64.b64encode(dbuf.getvalue()).decode("ascii")
            elif old_im is not None:
                visual_diff_pct = 100.0
                diff_b64 = old_b64
            elif new_im is not None:
                visual_diff_pct = 100.0
                diff_b64 = new_b64

            status = "unchanged"
            if not has_old:
                status = "inserted"
                total_added += 1
            elif not has_new:
                status = "deleted"
                total_deleted += 1
            elif ops or visual_diff_pct > 0.05:
                status = "modified"
                total_modified += 1
            else:
                identical_pages += 1

            similarity = (
                round(sm.ratio() * 100, 1)
                if (old_words or new_words)
                else (100.0 if visual_diff_pct <= 0.05 else 0.0)
            )
            results.append({
                "page": i + 1,
                "status": status,
                "similarity_percent": similarity,
                "visual_diff_percent": visual_diff_pct,
                "words_added": p_added,
                "words_deleted": p_deleted,
                "words_modified": p_replaced,
                "text_diffs": ops[:100],
                "old_image": old_b64,
                "new_image": new_b64,
                "diff_image": diff_b64,
            })

        avg_sim = round(sum(p["similarity_percent"] for p in results) / max(1, len(results)), 1)
        return {
            "old_page_count": old_doc.page_count,
            "new_page_count": new_doc.page_count,
            "pages_compared": len(results),
            "summary": {
                "inserted_pages": total_added,
                "deleted_pages": total_deleted,
                "modified_pages": total_modified,
                "identical_pages": identical_pages,
                "average_similarity": avg_sim,
                "unrelated_warning": avg_sim < 15.0 and len(results) > 0,
            },
            "pages": results,
        }
    finally:
        old_doc.close()
        new_doc.close()
