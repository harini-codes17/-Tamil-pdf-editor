"""Native in-process Tamil PDF-to-Word conversion package for Chuvadi Studio."""

from .converter import TamilConversionError, convert_tamil_pdf_to_docx
from .doc_builder import BookBuilder, clean_xml_text, create_base_document, set_run_font

__all__ = [
    "BookBuilder",
    "TamilConversionError",
    "clean_xml_text",
    "convert_tamil_pdf_to_docx",
    "create_base_document",
    "set_run_font",
]
