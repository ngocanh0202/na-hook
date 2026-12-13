"""Translate text fragments using a locally installed English to Vietnamese package."""
import json
import os
import sys
from contextlib import redirect_stdout


def main():
    os.environ["ARGOS_MODEL_PROVIDER"] = "OPENNMT"
    os.environ["ARGOS_CHUNK_TYPE"] = "ARGOSTRANSLATE"
    with redirect_stdout(sys.stderr):
        try:
            from argostranslate import package, translate
        except ImportError as error:
            sys.exit(f"Install argostranslate in NA_HOOK_PYTHON: {error}")
        if not any(p.from_code == "en" and p.to_code == "vi" for p in package.get_installed_packages()):
            sys.exit("Install the English to Vietnamese (en -> vi) Argos model first")
        translator = translate.get_translation_from_codes("en", "vi")
        if translator is None:
            sys.exit("Argos could not load en -> vi")
    for line in sys.stdin:
        texts = json.loads(line)
        with redirect_stdout(sys.stderr):
            results = []
            for text in texts:
                try:
                    results.append({"value": translator.translate(text).strip()})
                except Exception as error:
                    results.append({"error": str(error)[:250]})
        print(json.dumps(results), flush=True)



if __name__ == "__main__":
    main()
